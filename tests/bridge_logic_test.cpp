// Pruebas de la lógica del puente. Se compilan con g++ (ver package.json: npm run test:puente).
#include "../puente/bridge_logic.h"

#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

using namespace puente;

struct Rec : Output {
  std::vector<std::pair<uint32_t, int>> presses;
  std::vector<std::string> events;
  uint32_t* clock;
  explicit Rec(uint32_t* c) : clock(c) {}
  void press(int slot) override { presses.push_back({*clock, slot}); }
  void event(int slot, const char* what) override { events.push_back(std::to_string(slot) + ":" + what); }
};

static int failures = 0;
#define CHECK(cond, msg)                                    \
  do {                                                      \
    if (!(cond)) {                                          \
      std::printf("  FALLA: %s (linea %d)\n", msg, __LINE__); \
      failures++;                                           \
    }                                                       \
  } while (0)

const uint32_t S = 1000, M = 60 * S;

// Avanza el reloj de a 100 ms llamando tick.
static void run(Logic& L, uint32_t& now, uint32_t ms) {
  for (uint32_t t = 0; t < ms; t += 100) {
    now += 100;
    L.tick(now);
  }
}

static void test_10_min() {
  std::printf("10 minutos: una sola activación\n");
  uint32_t now = 5000;
  Rec r(&now);
  Logic L(&r);
  L.s[0].learned = true;
  CHECK(L.set(0, 600, now) == nullptr, "set ok");
  CHECK(r.presses.size() == 1 && r.presses[0].first == 5000, "oprime al empezar");
  run(L, now, 15 * M);
  CHECK(r.presses.size() == 1, "no vuelve a oprimir al terminar");
  CHECK(!L.s[0].on && !L.s[0].wantRun, "queda apagado y sin alquiler");
}

static void test_20_min() {
  std::printf("20 minutos: reactiva una vez, con margen\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  L.s[2].learned = true;
  L.set(2, 1200, now);
  run(L, now, 30 * M);
  CHECK(r.presses.size() == 2, "dos activaciones");
  if (r.presses.size() == 2) {
    uint32_t gap = r.presses[1].first - r.presses[0].first;
    CHECK(gap >= 10 * M + 5 * S && gap <= 10 * M + 6 * S, "reactiva 5 s después de que el carro se apaga solo");
  }
  CHECK(!L.s[2].on, "termina apagado");
}

static void test_30_min() {
  std::printf("30 minutos: tres activaciones\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  L.s[1].learned = true;
  L.set(1, 1800, now);
  run(L, now, 45 * M);
  CHECK(r.presses.size() == 3, "tres activaciones");
}

static void test_extend_running() {
  std::printf("Agregar 10 min mientras anda\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  L.s[0].learned = true;
  L.set(0, 600, now);
  run(L, now, 4 * M);
  L.set(0, 1200 - 240, now);  // la app manda lo que falta: 16 min
  CHECK(r.presses.size() == 1, "no oprime al agregar si está andando");
  run(L, now, 25 * M);
  CHECK(r.presses.size() == 2, "reactiva una vez más");
}

static void test_extend_after_off() {
  std::printf("Agregar tiempo cuando ya se apagó solo\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  L.s[0].learned = true;
  L.set(0, 600, now);
  run(L, now, 11 * M);
  CHECK(!L.s[0].on, "se apagó solo");
  L.set(0, 540, now);
  CHECK(r.presses.size() == 2, "oprime de una vez (ya pasó el margen)");
  CHECK(L.s[0].on, "queda andando");
}

static void test_finish_early() {
  std::printf("Terminar antes de tiempo apaga el carro\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  L.s[0].learned = true;
  L.set(0, 600, now);
  run(L, now, 3 * M);
  L.set(0, 0, now);
  CHECK(r.presses.size() == 2, "oprime para apagar");
  CHECK(!L.s[0].on, "queda apagado");
  run(L, now, 20 * M);
  CHECK(r.presses.size() == 2, "no vuelve a oprimir");
}

static void test_finish_after_auto_off() {
  std::printf("Terminar después de que se apagó solo NO oprime (no lo vuelve a encender)\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  L.s[0].learned = true;
  L.set(0, 600, now);
  run(L, now, 12 * M);
  L.set(0, 0, now);
  CHECK(r.presses.size() == 1, "solo la activación inicial");
}

static void test_not_learned() {
  std::printf("Botón sin aprender\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  CHECK(L.set(0, 600, now) != nullptr, "da error");
  CHECK(r.presses.empty(), "no transmite");
  CHECK(L.set(9, 600, now) != nullptr, "botón fuera de rango da error");
}

static void test_remote_manual_off() {
  std::printf("Si lo apagan con el control, el puente no lo vuelve a encender\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  L.s[0].learned = true;
  L.set(0, 1200, now);
  run(L, now, 3 * M);
  L.heard(0, now);
  L.heard(0, now + 300);  // repetición del mismo toque
  CHECK(!L.s[0].on && !L.s[0].wantRun, "apagado y sin reactivar");
  run(L, now, 20 * M);
  CHECK(r.presses.size() == 1, "no reactiva");
}

static void test_echo_ignored() {
  std::printf("El puente ignora su propia señal\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  L.s[0].learned = true;
  L.set(0, 600, now);
  L.heard(0, now + 200);
  CHECK(L.s[0].on && L.s[0].wantRun, "sigue andando");
}

static void test_sync() {
  std::printf("Retomar un alquiler sin oprimir (después de reiniciar el puente)\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  L.s[0].learned = true;
  L.sync(0, 900, 300, now);  // faltan 15 min, el carro arrancó hace 5
  CHECK(r.presses.empty(), "no oprime al retomar");
  run(L, now, 6 * M);
  CHECK(r.presses.size() == 1, "reactiva cuando se cumple su ciclo");
}

static void test_short_leftover() {
  std::printf("No reactiva si falta menos de 1 minuto\n");
  uint32_t now = 0;
  Rec r(&now);
  Logic L(&r);
  L.s[0].learned = true;
  L.set(0, 630, now);  // 10 min y medio
  run(L, now, 15 * M);
  CHECK(r.presses.size() == 1, "una sola activación");
}

static void test_millis_rollover() {
  std::printf("Funciona cuando el reloj interno da la vuelta\n");
  uint32_t now = 0xFFFFFFFFu - 2 * M;
  Rec r(&now);
  Logic L(&r);
  L.s[0].learned = true;
  L.set(0, 1200, now);
  run(L, now, 25 * M);
  CHECK(r.presses.size() == 2, "dos activaciones");
}

int main() {
  test_10_min();
  test_20_min();
  test_30_min();
  test_extend_running();
  test_extend_after_off();
  test_finish_early();
  test_finish_after_auto_off();
  test_not_learned();
  test_remote_manual_off();
  test_echo_ignored();
  test_sync();
  test_short_leftover();
  test_millis_rollover();
  if (failures) {
    std::printf("\n%d falla(s)\n", failures);
    return 1;
  }
  std::printf("\nTodas las pruebas del puente pasaron\n");
  return 0;
}
