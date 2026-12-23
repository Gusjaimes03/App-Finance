# Carritos Kids: control de alquiler de carros para niños

Aplicación web para manejar un negocio de alquiler de carros para niños:

- **Cronómetro automático por carro**: al alquilar, el tiempo empieza a correr. Faltando 1 minuto la tarjeta se pone amarilla. Cuando se acaba, se pone roja, suena una alarma, vibra y llega una notificación.
- **Tiempo mínimo de 10 minutos**, cobrado en bloques de 10 minutos.
- **Precios**: **$10.000** por bloque si se monta **1 niño** y **$15.000** si se montan **2 niños**. Se pueden cambiar en *Ajustes*.
- **Pagos en efectivo o Nequi**: al alquilar se marca **Efectivo**, **Nequi** o **Pago pendiente**.
- **Contabilidad del día**: producido, recaudado, cuentas por cobrar, gastos, utilidad, cierre de caja, libro diario de partida doble y balance de comprobación.

Funciona sin internet, guarda los datos en el mismo dispositivo y se puede instalar en el celular o la tablet como una app.

## Cómo se usa

### 0. Agregar tus carros por nombre
La primera vez la app no tiene carros. En **Pista** toca **+ Agregar carro**, escribe el nombre de cada carro (por ejemplo *Rayo McQueen*, *Ferrari rojo*, *Jeep rosado*) y elige su color. Con **Agregar y seguir con otro** (o la tecla Enter) puedes registrar todos tus carros seguidos.
- No se permiten dos carros con el mismo nombre.
- Para cambiar el nombre o el color, toca el lápiz ✎ en la tarjeta del carro o ve a **Ajustes → Carros**.
- Los reportes muestran lo producido por cada carro con su nombre. Si cambias un nombre, el historial anterior conserva el nombre que tenía.

### 1. Pista (operación diaria)
La pantalla está hecha para usarse fácil: letra grande, botones grandes y palabras sencillas.

**Orden automático:** arriba aparecen los carros **en uso**, del que termina primero al que termina de último. Los que ya se pasaron del tiempo quedan de primeros. Abajo aparecen los carros **libres**.

Para alquilar:
1. En un carro libre toque **1 NIÑO** o **2 NIÑOS**.
2. Elija el tiempo (10, 20, 30 o 60 min) y cómo pagó: **Efectivo**, **Nequi** o **Pago pendiente**.
3. Toque **EMPEZAR**. El botón muestra cuánto se cobra.

El nombre del niño es opcional y está en "Anotar nombre del niño".

En cada carro en uso se ve en grande el tiempo que le queda, a qué hora termina y si **PAGÓ** o **DEBE**. Botones:
- **+ 10 MIN**: agrega tiempo. Se cobra otro bloque, ahora o pendiente.
- **COBRAR**: aparece si el cliente debe.
- **TERMINAR**: deja el carro libre. Si se pasó del tiempo **no se cobra extra**; solo se cobra el tiempo que se pagó (o se agregó con + 10 MIN).

**Avisos:**
- Cuando a un carro le quedan **2 minutos**, la tarjeta se pone amarilla y una **voz** dice "A Rayo McQueen le faltan 2 minutos".
- Cuando se acaba el tiempo, la tarjeta se pone roja y suena una **alarma**. La voz dice "Se acabó el tiempo de Rayo McQueen" y lo repite cada 30 segundos hasta que alguien toque **Callar alarma** o **Terminar**.
- Arriba aparece una **barra roja** con el nombre del carro, aunque esté en otra pantalla. El botón **VER** lleva directo al carro.

**Letra más grande:** toque el botón **AA** de arriba a la derecha. Cambia entre normal, grande y muy grande. También se cambia en *Ajustes*.

> Mantenga la app abierta en pantalla mientras haya carros en uso, y suba el volumen. Toque la pantalla una vez al empezar para que el celular permita la alarma y la voz. En *Ajustes → Probar alarma y voz* puede escuchar cómo suena.

### 2. Registro
- Lista de todos los alquileres del día, con hora, carro, niños, tiempo, cliente, total, pagado, saldo y estado.
- **Cartera pendiente**: todos los que deben plata, de cualquier día, con un botón para cobrar.
- **Ver**: muestra el detalle y los movimientos. Desde ahí se puede **anular** un alquiler (por un error o una devolución) o marcar que el cliente **no pagó** (se contabiliza como pérdida).
- Exportar a CSV (se abre en Excel).

### 3. Contabilidad
Elige un día o un rango (Hoy, Ayer, 7 días, Este mes):
- **Producido (ventas)**: todo lo que se cobró en alquileres y tiempo adicional.
- **Recaudado**: el dinero que entró, separado en efectivo y digital, con el detalle por medio de pago.
- **Por cobrar**: lo que quedó pendiente de ese periodo, y el total de la cartera.
- **Gastos**: carga de baterías, mantenimiento, trabajadores, arriendo, transporte y otros.
- **Utilidad neta** y **flujo de caja**.
- Producido **por carro** y **por número de niños**, y **por día** cuando se elige un rango.
- **Cierre de caja**: base inicial + efectivo recibido − gastos en efectivo = efectivo que debe haber. Se escribe lo contado y la app muestra si sobra o falta. La diferencia queda contabilizada.
- **Libro diario** (partida doble) y **balance de comprobación**. Las sumas siempre cuadran.
- **Imprimir** el reporte o exportar el libro diario a CSV.

**Notificaciones en el celular:** en *Ajustes → Notificaciones* toque **Activar notificaciones**. Llega un aviso cuando a un carro le falta poco y cuando se le acaba el tiempo.
- **Android (Chrome):** funciona desde el navegador.
- **iPhone:** solo funciona si la app está en la pantalla de inicio (Safari → Compartir → *Agregar a pantalla de inicio*), y se activa desde la app abierta con ese ícono. Los datos de Safari no pasan solos al ícono: descargue un respaldo y restáurelo allá.
- Deje la app abierta en pantalla mientras haya carros andando: si el celular se bloquea, el navegador puede pausar los avisos.

**Control remoto de los carros (opcional):** con un *puente* (ESP32 + radio de 433/315 MHz) la app enciende cada carro con la señal de su control al tocar **Empezar**, lo reactiva cada 10 minutos si el alquiler es más largo y lo apaga al tocar **Terminar**. Funciona por Bluetooth, sin internet, desde Chrome (Android) o Bluefy (iPhone). Guía para armarlo e instalarlo: [instalar-puente](instalar-puente/index.html). Detalles técnicos: [puente/README.md](puente/README.md).

**Actualizar:** la app se actualiza sola al abrirla con internet. También puede ir a *Ajustes → Actualizar ahora*. Los datos no se borran.

#### Cuentas contables usadas (PUC Colombia, como referencia)
| Movimiento | Débito | Crédito |
|---|---|---|
| Alquiler / tiempo adicional / tiempo extra | 1305 Clientes | 4155 Ingresos por alquiler |
| Pago en efectivo | 1105 Caja | 1305 Clientes |
| Pago por Nequi | 1110 Bancos | 1305 Clientes |
| Cliente no pagó | 5199 Cartera no cobrada | 1305 Clientes |
| Gasto | 51xx según la categoría | 1105 Caja / 1110 Bancos (Nequi) |
| Faltante de caja | 5395 Faltantes | 1105 Caja |
| Sobrante de caja | 1105 Caja | 4295 Sobrantes |

Valida los códigos con tu contador si los vas a llevar a la contabilidad formal.

### 4. Ajustes
- Agregar carros por nombre, renombrarlos, cambiar el color, desactivarlos o eliminarlos.
- Cambiar precios, minutos por bloque, tiempo mínimo, opciones de tiempo, tolerancia y alarma.
- **Respaldo**: descarga un archivo `.json` con todos los datos y restáuralo en otro dispositivo. Hazlo seguido, porque si se borran los datos del navegador se pierde la información. Si hay alquileres de días anteriores sin copia, la pista muestra un aviso amarillo con el botón **Descargar copia**.
- **Avisos**: cuántos minutos antes avisar (2 por defecto), alarma sonora y aviso con voz.

## Cómo abrirla

- **Lo más fácil**: abre `index.html` con doble clic en Chrome o Edge. Así funciona todo menos la instalación como app y el modo sin internet.
- **Publicarla con GitHub Pages** para usarla desde el celular: en el repositorio ve a *Settings → Pages*, elige la rama y la carpeta raíz (`/`). Abre el enlace en el celular y usa *Agregar a la pantalla de inicio*.
- **En local con servidor**: `npm start` y abre http://localhost:8080.

Los datos quedan guardados en el navegador del dispositivo donde se usa la app. Cada dispositivo tiene sus propios datos.

## Desarrollo

```
js/core.js    Lógica de negocio: precios, tiempos, pagos, reportes y libro diario (sin dependencias)
js/store.js   Guardado en localStorage y respaldos
js/app.js     Interfaz
css/styles.css
sw.js         Service worker para el modo sin internet
tests/        Pruebas de la lógica (node --test)
```

Pruebas: `npm test` (requiere Node 18 o superior; no hay dependencias que instalar).
