# Puente Carritos Kids (ESP32)

Programa para el aparatico que activa los carros desde la app. La guía para armarlo e
instalarlo (con botón de instalación desde el navegador) está en
[`instalar-puente/`](../instalar-puente/index.html), publicada en
https://gusjaimes03.github.io/App-Finance/instalar-puente/.

## Archivos

- `bridge_logic.h`: lógica de tiempos (sin Arduino). Se prueba con `npm run test:puente`.
- `puente_main.cpp`: Bluetooth (BLE), radio (rc-switch) y memoria de los botones aprendidos.
- `puente.ino`: archivo vacío que necesita Arduino para abrir la carpeta como proyecto.

## Compilar

Con Arduino IDE: placa **ESP32 Dev Module** (core de Espressif 3.0.x), esquema de partición
**Huge APP**, librería **rc-switch** (sui77). Abrir `puente/puente.ino` y subir.

Con arduino-cli:

```bash
arduino-cli compile -b esp32:esp32:esp32:PartitionScheme=huge_app --export-binaries puente
```

Para actualizar el instalador web, copiar de `puente/build/esp32.esp32.esp32/`:

| Archivo de compilación | Archivo en `instalar-puente/` | Dirección |
|---|---|---|
| `puente.ino.bootloader.bin` | `bootloader.bin` | 0x1000 |
| `puente.ino.partitions.bin` | `partitions.bin` | 0x8000 |
| `boot_app0.bin` (del core: `tools/partitions/`) | `boot_app0.bin` | 0xE000 |
| `puente.ino.bin` | `firmware.bin` | 0x10000 |

No se usa el `merged.bin` para no borrar la memoria (NVS) donde quedan los botones aprendidos.

## Protocolo Bluetooth

Servicio tipo "UART" de Nordic (`6e400001-…`). La app escribe líneas de texto en `6e400002-…`
y el puente responde por notificaciones en `6e400003-…`. Botones del 1 al 8
(Control 1: 1-4, Control 2: 5-8).

| Orden | Qué hace |
|---|---|
| `SET b s` | El carro del botón `b` debe andar `s` segundos desde ahora (`0` = apagar si está andando). |
| `SYNC b s f` | Retomar un alquiler en curso sin oprimir el botón (`f` = segundos desde que el carro arrancó). |
| `PRESS b` | Oprimir el botón una vez. |
| `LEARN b` | Aprender la señal del botón (20 s). Responde `L b ok` o `L b tiempo`. |
| `FORGET b` | Olvidar el botón. |
| `CFG c m` | Cronómetro del carro `c` segundos y espera `m` segundos antes de reactivar. |
| `STATUS` | Una línea `S b andando segundos_restantes aprendido` por botón. |

Avisos: `HOLA v`, `OK …`, `ERR b motivo`, `E b apagado|encendido|fin|control-on|control-off`.
