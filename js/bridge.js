/**
 * Conexión por Bluetooth con el puente que activa los carros (ver puente/README.md).
 * Funciona en Chrome (Android, computador) y en el navegador Bluefy (iPhone).
 * Safari no permite Bluetooth desde páginas web.
 */
(function (global) {
  'use strict';

  const SVC = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  const RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // la app escribe aquí
  const TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // el puente avisa por aquí

  const listeners = new Set();
  let device = null;
  let rxChar = null;
  let status = 'off'; // off | connecting | on
  let wantConnected = false;
  let retryTimer = null;
  let buffer = '';
  let chain = Promise.resolve();
  const waiters = new Set();

  const supported = () => Boolean(global.navigator && navigator.bluetooth && navigator.bluetooth.requestDevice);

  function emit(type, data) {
    for (const fn of listeners) {
      try {
        fn(type, data);
      } catch (_) {
        /* un oyente con error no debe tumbar a los demás */
      }
    }
  }

  function setStatus(s) {
    if (status === s) return;
    status = s;
    emit('status', s);
  }

  function onLine(line) {
    emit('line', line);
    for (const w of [...waiters]) {
      if (w.match(line)) {
        waiters.delete(w);
        clearTimeout(w.timer);
        w.resolve(line);
      }
    }
  }

  function onNotify(ev) {
    const v = ev.target.value;
    buffer += new TextDecoder().decode(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (line) onLine(line);
    }
  }

  /** Espera una línea del puente que cumpla la condición. */
  function waitFor(match, ms) {
    return new Promise((resolve, reject) => {
      const w = { match, resolve };
      w.timer = setTimeout(() => {
        waiters.delete(w);
        reject(new Error('El puente no respondió'));
      }, ms);
      waiters.add(w);
    });
  }

  async function setup() {
    setStatus('connecting');
    const server = await device.gatt.connect();
    const svc = await server.getPrimaryService(SVC);
    rxChar = await svc.getCharacteristic(RX);
    const txChar = await svc.getCharacteristic(TX);
    txChar.removeEventListener('characteristicvaluechanged', onNotify);
    txChar.addEventListener('characteristicvaluechanged', onNotify);
    await txChar.startNotifications();
    buffer = '';
    chain = Promise.resolve();
    setStatus('on');
    emit('connected');
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    if (!wantConnected || !device) return;
    retryTimer = setTimeout(async () => {
      if (!wantConnected || status === 'on') return;
      try {
        await setup();
      } catch (_) {
        setStatus('off');
        scheduleRetry();
      }
    }, 3000);
  }

  function onDisconnected() {
    rxChar = null;
    setStatus('off');
    emit('disconnected');
    scheduleRetry();
  }

  /** Pide al usuario elegir el puente (debe llamarse desde un toque). */
  async function connect() {
    if (!supported()) throw new Error('Este navegador no tiene Bluetooth');
    wantConnected = true;
    if (!device) {
      device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [SVC] }, { namePrefix: 'Carritos' }],
        optionalServices: [SVC],
      });
      device.addEventListener('gattserverdisconnected', onDisconnected);
    }
    try {
      await setup();
    } catch (err) {
      setStatus('off');
      scheduleRetry();
      throw err;
    }
  }

  function disconnect() {
    wantConnected = false;
    clearTimeout(retryTimer);
    if (device && device.gatt.connected) device.gatt.disconnect();
    setStatus('off');
  }

  /** Envía una orden al puente. Las escrituras van una por una (Bluetooth no admite dos a la vez). */
  function send(line) {
    if (status !== 'on' || !rxChar) return Promise.reject(new Error('Puente no conectado'));
    const data = new TextEncoder().encode(line + '\n');
    const ch = rxChar;
    const p = chain.then(() => (ch.writeValueWithResponse ? ch.writeValueWithResponse(data) : ch.writeValue(data)));
    chain = p.catch(() => {});
    return p;
  }

  /** Estado de los 8 botones: [{ button, on, remaining, learned }]. */
  async function getStatus() {
    const seen = new Map();
    const all = waitFor((l) => {
      const m = /^S (\d) ([01]) (\d+) ([01])$/.exec(l);
      if (m) seen.set(Number(m[1]), { button: Number(m[1]), on: m[2] === '1', remaining: Number(m[3]), learned: m[4] === '1' });
      return seen.size >= 8;
    }, 4000);
    await send('STATUS');
    await all;
    return [...seen.values()].sort((a, b) => a.button - b.button);
  }

  /** Aprender la señal de un botón del control: resuelve true si se aprendió. */
  async function learn(button) {
    const done = waitFor((l) => l === `L ${button} ok` || l === `L ${button} tiempo`, 30000);
    await send(`LEARN ${button}`);
    return (await done) === `L ${button} ok`;
  }

  global.Bridge = {
    supported,
    connect,
    disconnect,
    send,
    getStatus,
    learn,
    get status() {
      return status;
    },
    get deviceName() {
      return device ? device.name : '';
    },
    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
