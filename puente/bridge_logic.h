// Lógica del puente (sin dependencias de Arduino, para poder probarla en el computador).
//
// Cada carro tiene un cronómetro propio de 10 minutos que se enciende y se apaga con el
// mismo botón del control. El puente no puede saber si el carro está andando, así que
// lleva la cuenta: "lo encendí a tal hora, a los 10 minutos se apaga solo".
//
// Ranuras (slots): 0..7 = Control 1 botón 1..4, Control 2 botón 1..4.
#pragma once
#include <stdint.h>

namespace puente {

const int SLOTS = 8;

struct Config {
  uint32_t cycleMs = 600000;        // duración del cronómetro del carro (10 min)
  uint32_t marginMs = 5000;         // espera después de que el carro se apaga solo antes de reactivarlo
  uint32_t minStartMs = 60000;      // no reactivar si falta menos de esto
  uint32_t echoIgnoreMs = 1500;     // ignorar lo que el receptor oye justo después de transmitir
  uint32_t remoteDebounceMs = 1200; // un toque del control manda la señal varias veces
};

struct Slot {
  bool learned = false;  // ya se aprendió la señal de este botón
  bool on = false;       // el carro está andando (según la cuenta del puente)
  uint32_t onSince = 0;
  bool autoOff = false;  // se apagó solo por su cronómetro: esperar el margen antes de reactivar
  uint32_t offAt = 0;
  bool wantRun = false;  // hay un alquiler pagado que todavía no termina
  uint32_t runUntil = 0;
  bool heardOnce = false;
  uint32_t lastHeard = 0;
};

// Comparaciones que funcionan aunque millis() dé la vuelta (cada ~49 días).
inline bool reached(uint32_t now, uint32_t t) { return (int32_t)(now - t) >= 0; }
inline uint32_t remainingMs(uint32_t now, uint32_t t) { return reached(now, t) ? 0 : t - now; }

class Output {
 public:
  virtual ~Output() {}
  virtual void press(int slot) = 0;                       // transmitir la señal del botón
  virtual void event(int slot, const char* what) = 0;     // avisar a la app
};

class Logic {
 public:
  Config cfg;
  Slot s[SLOTS];

  explicit Logic(Output* o) : out_(o) {}

  static bool valid(int i) { return i >= 0 && i < SLOTS; }

  // Tiempo que debe andar el carro desde ahora (0 = apagar). Devuelve nullptr o un error.
  const char* set(int i, uint32_t secs, uint32_t now) {
    if (!valid(i)) return "boton";
    Slot& x = s[i];
    if (!x.learned) return "noaprendido";
    if (secs == 0) {
      x.wantRun = false;
      if (x.on) doPress(i, now);  // estaba andando: apagarlo
      return nullptr;
    }
    x.wantRun = true;
    x.runUntil = now + secs * 1000UL;
    tick(now);
    return nullptr;
  }

  // Tomar un alquiler que ya estaba en curso (por ejemplo, el puente se reinició)
  // sin oprimir el botón. phaseSecs = segundos desde la última vez que el carro arrancó.
  const char* sync(int i, uint32_t secs, uint32_t phaseSecs, uint32_t now) {
    if (!valid(i)) return "boton";
    Slot& x = s[i];
    if (secs == 0) {
      x.wantRun = false;
      return nullptr;
    }
    x.wantRun = true;
    x.runUntil = now + secs * 1000UL;
    uint32_t phaseMs = phaseSecs * 1000UL;
    if (phaseMs < cfg.cycleMs) {
      x.on = true;
      x.onSince = now - phaseMs;
      x.autoOff = false;
    } else {
      x.on = false;
      x.autoOff = true;
      x.offAt = now;
    }
    return nullptr;
  }

  // Oprimir el botón a mano (desde la app).
  const char* manualPress(int i, uint32_t now) {
    if (!valid(i)) return "boton";
    if (!s[i].learned) return "noaprendido";
    doPress(i, now);
    return nullptr;
  }

  // Llamar seguido (en cada vuelta del loop).
  void tick(uint32_t now) {
    for (int i = 0; i < SLOTS; i++) {
      Slot& x = s[i];
      if (x.on && reached(now, x.onSince + cfg.cycleMs)) {
        x.on = false;
        x.autoOff = true;
        x.offAt = x.onSince + cfg.cycleMs;
        out_->event(i, "apagado");
      }
      if (x.wantRun && reached(now, x.runUntil)) {
        x.wantRun = false;
        out_->event(i, "fin");
      }
      if (x.wantRun && !x.on && x.learned) {
        if (remainingMs(now, x.runUntil) < cfg.minStartMs) continue;
        if (x.autoOff && !reached(now, x.offAt + cfg.marginMs)) continue;
        doPress(i, now);
        out_->event(i, "encendido");
      }
    }
  }

  // El receptor oyó la señal de este botón (alguien usó el control físico).
  void heard(int i, uint32_t now) {
    if (!valid(i)) return;
    if (txOnce_ && !reached(now, lastTx_ + cfg.echoIgnoreMs)) return;
    Slot& x = s[i];
    bool repeat = x.heardOnce && !reached(now, x.lastHeard + cfg.remoteDebounceMs);
    x.heardOnce = true;
    x.lastHeard = now;
    if (repeat) return;
    x.on = !x.on;
    if (x.on) {
      x.onSince = now;
      x.autoOff = false;
      out_->event(i, "control-on");
    } else {
      x.autoOff = false;
      x.offAt = now;
      x.wantRun = false;  // lo apagaron a mano: no volver a encenderlo
      out_->event(i, "control-off");
    }
  }

  uint32_t remainingSecs(int i, uint32_t now) const {
    const Slot& x = s[i];
    return x.wantRun ? (remainingMs(now, x.runUntil) + 999) / 1000 : 0;
  }

 private:
  Output* out_;
  bool txOnce_ = false;
  uint32_t lastTx_ = 0;

  void doPress(int i, uint32_t now) {
    out_->press(i);
    txOnce_ = true;
    lastTx_ = now;
    Slot& x = s[i];
    x.on = !x.on;
    x.autoOff = false;
    if (x.on) x.onSince = now;
    else x.offAt = now;
  }
};

}  // namespace puente
