// Puente Carritos Kids (ESP32).
//
// Conexiones (ver puente/README.md):
//   Transmisor 433/315 MHz:  VCC -> VIN (5V)   GND -> GND   DATA -> GPIO 4
//   Receptor   433/315 MHz:  VCC -> 3V3        GND -> GND   DATA -> GPIO 27
//   LED de la placa (GPIO 2): parpadea al transmitir, rápido mientras aprende.
//
// Protocolo por Bluetooth (BLE, servicio tipo "UART" de Nordic), una orden por línea.
// Los botones van de 1 a 8 (Control 1: botones 1-4, Control 2: botones 5-8).
//   SET b s       el carro del botón b debe andar s segundos desde ahora (0 = apagar)
//   SYNC b s f    retomar un alquiler en curso sin oprimir (f = segundos desde que arrancó)
//   PRESS b       oprimir el botón una vez
//   LEARN b       aprender la señal del botón b (oprímalo en el control antes de 20 s)
//   FORGET b      olvidar el botón b
//   CFG c m       duración del cronómetro del carro (c seg) y espera antes de reactivar (m seg)
//   STATUS        responde una línea "S b andando segundos aprendido" por botón
// Respuestas: "OK ...", "ERR b motivo", "L b ok" / "L b tiempo", "E b evento", "HOLA v".
#include <Arduino.h>
#include <BLE2902.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <Preferences.h>
#include <RCSwitch.h>

#include <string>

#include "bridge_logic.h"

static const char* VERSION = "1";
static const int PIN_TX = 4;
static const int PIN_RX = 27;
static const int PIN_LED = 2;
static const uint32_t LEARN_MS = 20000;

#define SVC_UUID "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define RX_UUID "6e400002-b5a3-f393-e0a9-e50e24dcca9e"  // la app escribe aquí
#define TX_UUID "6e400003-b5a3-f393-e0a9-e50e24dcca9e"  // el puente avisa por aquí

struct Code {
  uint32_t value;
  uint8_t bits;
  uint8_t protocol;
  uint16_t pulse;
};

static RCSwitch rc;
static Preferences prefs;
static Code codes[puente::SLOTS];
static BLECharacteristic* txChar = nullptr;
static volatile bool connected = false;
static bool wasConnected = false;

// Órdenes recibidas por Bluetooth: se guardan aquí y se ejecutan en loop().
static const int QSIZE = 16;
static std::string queue_[QSIZE];
static int qHead = 0, qTail = 0;
static portMUX_TYPE qMux = portMUX_INITIALIZER_UNLOCKED;

static int learning = -1;
static uint32_t learnUntil = 0;
static uint32_t ledOffAt = 0;

static void send(const std::string& line) {
  Serial.printf("> %s\n", line.c_str());
  if (!connected || !txChar) return;
  std::string msg = line + "\n";
  txChar->setValue((uint8_t*)msg.data(), msg.size());
  txChar->notify();
  delay(8);  // dar tiempo entre avisos seguidos
}

static void blink(uint32_t ms) {
  digitalWrite(PIN_LED, HIGH);
  ledOffAt = millis() + ms;
}

class Radio : public puente::Output {
 public:
  void press(int slot) override {
    const Code& c = codes[slot];
    rc.setProtocol(c.protocol);
    rc.setPulseLength(c.pulse);
    rc.setRepeatTransmit(12);
    rc.send(c.value, c.bits);
    blink(300);
    Serial.printf("TX boton %d\n", slot + 1);
  }
  void event(int slot, const char* what) override { send("E " + std::to_string(slot + 1) + " " + what); }
};

static Radio radio;
static puente::Logic logic(&radio);

static void saveCode(int i) {
  char key[4] = {'c', (char)('0' + i), 0};
  prefs.putBytes(key, &codes[i], sizeof(Code));
}

static void loadAll() {
  for (int i = 0; i < puente::SLOTS; i++) {
    char key[4] = {'c', (char)('0' + i), 0};
    Code c;
    if (prefs.getBytes(key, &c, sizeof(Code)) == sizeof(Code) && c.bits > 0) {
      codes[i] = c;
      logic.s[i].learned = true;
    }
  }
  logic.cfg.cycleMs = prefs.getUInt("cycle", 600) * 1000UL;
  logic.cfg.marginMs = prefs.getUInt("margin", 5) * 1000UL;
}

class ServerCb : public BLEServerCallbacks {
  void onConnect(BLEServer*) override { connected = true; }
  void onDisconnect(BLEServer*) override { connected = false; }
};

class RxCb : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* ch) override {
    auto v = ch->getValue();  // String en el core 3.x, std::string en el 2.x
    std::string data(v.c_str(), v.length());
    size_t start = 0;
    while (start < data.size()) {
      size_t end = data.find('\n', start);
      if (end == std::string::npos) end = data.size();
      std::string line = data.substr(start, end - start);
      start = end + 1;
      if (line.empty()) continue;
      portENTER_CRITICAL(&qMux);
      int next = (qTail + 1) % QSIZE;
      if (next != qHead) {
        queue_[qTail] = line;
        qTail = next;
      }
      portEXIT_CRITICAL(&qMux);
    }
  }
};

static bool popCommand(std::string& out) {
  bool ok = false;
  portENTER_CRITICAL(&qMux);
  if (qHead != qTail) {
    out = queue_[qHead];
    qHead = (qHead + 1) % QSIZE;
    ok = true;
  }
  portEXIT_CRITICAL(&qMux);
  return ok;
}

static void sendStatus() {
  uint32_t now = millis();
  for (int i = 0; i < puente::SLOTS; i++) {
    send("S " + std::to_string(i + 1) + " " + (logic.s[i].on ? "1" : "0") + " " +
         std::to_string(logic.remainingSecs(i, now)) + " " + (logic.s[i].learned ? "1" : "0"));
  }
}

static void reply(const char* err, const char* cmd, int b) {
  if (err) send("ERR " + std::to_string(b) + " " + err);
  else send(std::string("OK ") + cmd + " " + std::to_string(b));
}

static void handle(const std::string& line) {
  char cmd[12] = {0};
  long a = 0, b = 0, c = 0;
  int n = sscanf(line.c_str(), "%11s %ld %ld %ld", cmd, &a, &b, &c);
  if (n < 1) return;
  uint32_t now = millis();
  int slot = (int)a - 1;
  std::string k(cmd);
  if (k == "SET" && n >= 3) {
    reply(logic.set(slot, b < 0 ? 0 : (uint32_t)b, now), "SET", a);
  } else if (k == "SYNC" && n >= 4) {
    reply(logic.sync(slot, b < 0 ? 0 : (uint32_t)b, c < 0 ? 0 : (uint32_t)c, now), "SYNC", a);
  } else if (k == "PRESS" && n >= 2) {
    reply(logic.manualPress(slot, now), "PRESS", a);
  } else if (k == "LEARN" && n >= 2) {
    if (!puente::Logic::valid(slot)) return reply("boton", "LEARN", a);
    learning = slot;
    learnUntil = now + LEARN_MS;
    rc.resetAvailable();
    send("OK LEARN " + std::to_string(a));
  } else if (k == "FORGET" && n >= 2) {
    if (!puente::Logic::valid(slot)) return reply("boton", "FORGET", a);
    char key[4] = {'c', (char)('0' + slot), 0};
    prefs.remove(key);
    logic.s[slot] = puente::Slot();
    reply(nullptr, "FORGET", a);
  } else if (k == "CFG" && n >= 3) {
    uint32_t cyc = a < 60 ? 60 : (uint32_t)a, mar = b < 0 ? 0 : (uint32_t)b;
    logic.cfg.cycleMs = cyc * 1000UL;
    logic.cfg.marginMs = mar * 1000UL;
    prefs.putUInt("cycle", cyc);
    prefs.putUInt("margin", mar);
    send("OK CFG");
  } else if (k == "STATUS") {
    sendStatus();
  } else {
    send("ERR 0 orden");
  }
}

static void checkRadio() {
  if (!rc.available()) return;
  uint32_t value = rc.getReceivedValue();
  uint8_t bits = rc.getReceivedBitlength();
  uint8_t proto = rc.getReceivedProtocol();
  uint16_t pulse = rc.getReceivedDelay();
  rc.resetAvailable();
  if (value == 0 || bits < 8) return;  // ruido
  uint32_t now = millis();
  if (learning >= 0) {
    codes[learning] = {value, bits, proto, pulse};
    saveCode(learning);
    logic.s[learning] = puente::Slot();
    logic.s[learning].learned = true;
    Serial.printf("Aprendido boton %d: %lu/%u bits, protocolo %u, pulso %u\n", learning + 1,
                  (unsigned long)value, bits, proto, pulse);
    send("L " + std::to_string(learning + 1) + " ok");
    learning = -1;
    digitalWrite(PIN_LED, LOW);
    return;
  }
  for (int i = 0; i < puente::SLOTS; i++) {
    if (logic.s[i].learned && codes[i].value == value && codes[i].bits == bits) {
      logic.heard(i, now);
      break;
    }
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_LED, OUTPUT);
  prefs.begin("puente", false);
  loadAll();

  rc.enableTransmit(PIN_TX);
  rc.enableReceive(digitalPinToInterrupt(PIN_RX));

  BLEDevice::init("Carritos-Puente");
  BLEServer* server = BLEDevice::createServer();
  server->setCallbacks(new ServerCb());
  BLEService* svc = server->createService(SVC_UUID);
  txChar = svc->createCharacteristic(TX_UUID, BLECharacteristic::PROPERTY_NOTIFY);
  txChar->addDescriptor(new BLE2902());
  BLECharacteristic* rxChar =
      svc->createCharacteristic(RX_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  rxChar->setCallbacks(new RxCb());
  svc->start();
  BLEAdvertising* adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(SVC_UUID);
  adv->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.println("Puente listo");
}

void loop() {
  uint32_t now = millis();

  if (connected && !wasConnected) {
    wasConnected = true;
    delay(300);
    send(std::string("HOLA ") + VERSION);
  } else if (!connected && wasConnected) {
    wasConnected = false;
    delay(300);
    BLEDevice::startAdvertising();  // dejar que el celular se vuelva a conectar
  }

  std::string cmd;
  while (popCommand(cmd)) handle(cmd);

  checkRadio();

  if (learning >= 0) {
    if (puente::reached(now, learnUntil)) {
      send("L " + std::to_string(learning + 1) + " tiempo");
      learning = -1;
      digitalWrite(PIN_LED, LOW);
    } else {
      digitalWrite(PIN_LED, (now / 120) % 2);  // parpadeo rápido: esperando el control
    }
  } else if (ledOffAt && puente::reached(now, ledOffAt)) {
    digitalWrite(PIN_LED, LOW);
    ledOffAt = 0;
  }

  logic.tick(now);
  delay(20);
}
