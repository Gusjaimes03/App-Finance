/* Interfaz de la app: pista con cronómetros, registro, contabilidad y ajustes. */
(function () {
  'use strict';
  const C = window.Core;
  const S = window.Store;

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));
  const esc = (v) =>
    String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const money = (v) => C.formatMoney(v);
  const today = () => C.dayKey(Date.now());

  let state = S.load();
  const ui = {
    view: 'pista',
    from: today(),
    to: today(),
    regDay: today(),
    silenced: new Set(),
    notified: new Set(),
    warned: new Set(),
    lastSpoken: new Map(),
    lastBeep: 0,
    saveFailed: false,
    bridgeLearned: {}, // botón del control -> ya aprendido en el puente
  };
  const BASE_TITLE = document.title;

  // ---------------------------------------------------------------- utilidades
  function persist() {
    const ok = S.save(state);
    if (!ok && !ui.saveFailed) toast('No se pudo guardar en este navegador. Descarga un respaldo en Ajustes.', 'error');
    ui.saveFailed = !ok;
  }

  function commit() {
    persist();
    render();
  }

  let toastTimer;
  function toast(msg, kind = 'ok') {
    const el = $('#toast');
    el.textContent = msg;
    el.className = `toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.className = 'toast'), 3200);
  }

  function attempt(fn) {
    try {
      fn();
      return true;
    } catch (err) {
      toast(err.message || String(err), 'error');
      return false;
    }
  }

  function findRental(id) {
    return state.rentals.find((r) => r.id === id);
  }

  function activeRentals() {
    return state.rentals.filter((r) => r.status === 'active');
  }

  function download(name, content, type) {
    const blob = new Blob([content], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  const APP_VERSION = '13';

  /** Busca la versión nueva de la app y recarga. Los datos quedan en el dispositivo. */
  async function updateApp() {
    toast('Buscando actualización…');
    try {
      const reg = navigator.serviceWorker && (await navigator.serviceWorker.getRegistration());
      if (reg) await reg.update();
    } catch (_) {
      /* sin internet: se recarga igual */
    }
    setTimeout(() => location.reload(), 400);
  }

  // ---------------------------------------------------------------- puente (control remoto)
  const B = window.Bridge;
  const bridgeOn = () => Boolean(state.settings.bridgeEnabled && B);
  const bridgeReady = () => bridgeOn() && B.status === 'on';
  const slotOf = (carId) => {
    const c = state.cars.find((x) => x.id === carId);
    return c && c.remoteSlot ? Number(c.remoteSlot) : 0;
  };
  const slotLabel = (n) => `Control ${n <= 4 ? 1 : 2} · botón ${'ABCD'[(n - 1) % 4]}`;
  const carOfSlot = (n) => state.cars.find((c) => Number(c.remoteSlot) === n);

  function bridgeSend(line, carName) {
    if (!bridgeOn()) return;
    if (B.status !== 'on') {
      toast(`Puente desconectado: active ${carName} con el control`, 'warn');
      return;
    }
    B.send(line).catch(() => toast(`No se pudo enviar la orden de ${carName} al puente`, 'warn'));
  }

  /** Le dice al puente cuánto tiempo debe andar el carro de este alquiler (0 si ya terminó). */
  function bridgeRun(r) {
    const b = slotOf(r.carId);
    if (!bridgeOn() || !b) return;
    const secs = r.status === 'active' ? Math.max(0, Math.round((C.endAt(r) - Date.now()) / 1000)) : 0;
    bridgeSend(`SET ${b} ${secs}`, r.carName);
  }

  /** Al conectar: configurar el puente y ponerlo al día con los alquileres en pista. */
  async function bridgeSync() {
    const s = state.settings;
    const cycle = Math.round(s.bridgeCycleMinutes * 60);
    await B.send(`CFG ${cycle} ${Math.round(s.bridgeMarginSeconds)}`);
    const st = await B.getStatus();
    ui.bridgeLearned = Object.fromEntries(st.map((x) => [x.button, x.learned]));
    const now = Date.now();
    const byButton = new Map();
    for (const r of activeRentals()) {
      const b = slotOf(r.carId);
      if (b) byButton.set(b, r);
    }
    for (const x of st) {
      const r = byButton.get(x.button);
      if (r) {
        const secs = Math.max(0, Math.round((C.endAt(r) - now) / 1000));
        if (!x.learned || secs === 0) continue;
        if (x.remaining === 0) {
          // El puente no conocía este alquiler (se reinició): retomarlo sin oprimir el botón.
          const phase = Math.floor((now - r.startAt) / 1000) % cycle;
          await B.send(`SYNC ${x.button} ${secs} ${phase}`);
        } else if (Math.abs(x.remaining - secs) > 5) {
          await B.send(`SET ${x.button} ${secs}`);
        }
      } else if (x.remaining > 0) {
        await B.send(`SET ${x.button} 0`);
      }
    }
    if (!$('#modal').open) render();
  }

  function onBridgeLine(line) {
    let m = /^ERR (\d) (\S+)/.exec(line);
    if (m) {
      const car = carOfSlot(Number(m[1]));
      const who = car ? car.name : `el botón ${m[1]}`;
      if (m[2] === 'noaprendido') toast(`El puente no conoce el botón de ${who}. Apréndalo en Ajustes.`, 'warn');
      else toast(`El puente no pudo con ${who} (${m[2]})`, 'warn');
      return;
    }
    m = /^E (\d) (\S+)/.exec(line);
    if (m) {
      const car = carOfSlot(Number(m[1]));
      if (!car) return;
      if (m[2] === 'control-off') toast(`${car.name}: lo apagaron con el control`, 'warn');
      else if (m[2] === 'control-on') toast(`${car.name}: lo encendieron con el control`);
      else if (m[2] === 'encendido' && activeRentals().some((r) => r.carId === car.id && C.endAt(r) - Date.now() > 60000))
        toast(`${car.name}: el puente lo volvió a encender`);
    }
  }

  if (B) {
    B.on((type, data) => {
      if (type === 'status' && !$('#modal').open) render();
      if (type === 'connected') {
        toast('Puente conectado');
        bridgeSync().catch(() => toast('No se pudo leer el estado del puente', 'warn'));
      }
      if (type === 'line') onBridgeLine(data);
    });
  }

  async function bridgeConnect() {
    if (!B || !B.supported()) {
      toast(isIOS ? 'En iPhone abra la app en el navegador Bluefy' : 'Este navegador no tiene Bluetooth. Use Chrome.', 'warn');
      return;
    }
    try {
      await B.connect();
    } catch (err) {
      if (err && err.name === 'NotFoundError') return; // canceló la búsqueda
      toast('No se pudo conectar con el puente. ¿Está prendido y cerca?', 'warn');
    }
  }

  function bridgeBar() {
    if (!bridgeOn()) return '';
    if (B.status === 'on') return `<div class="bridge-bar on"><span class="dot"></span>Puente conectado</div>`;
    if (B.status === 'connecting') return `<div class="bridge-bar"><span class="dot"></span>Conectando con el puente…</div>`;
    if (!B.supported())
      return `<section class="notice warn-note"><p><strong>Este navegador no tiene Bluetooth.</strong> Para que la app active los carros, ábrala en ${isIOS ? 'el navegador <b>Bluefy</b> (App Store)' : '<b>Chrome</b>'}.</p></section>`;
    return `<section class="notice warn-note"><p><strong>Puente desconectado.</strong> Los carros no se activan solos: use el control.</p>
      <button class="btn warn big" data-action="bridge-connect">Conectar puente</button></section>`;
  }

  function bridgePanel() {
    const s = state.settings;
    const intro = `<p class="sub">Con un <b>puente</b> (un aparatico con Bluetooth y radio) la app activa cada carro con la misma señal del control remoto al tocar <b>Empezar</b>, y lo apaga al tocar <b>Terminar</b>.
      <a href="instalar-puente/" target="_blank" rel="noopener">Cómo armar e instalar el puente</a>.</p>`;
    const toggle = `<label class="check"><input type="checkbox" data-change="bridge-enabled" ${s.bridgeEnabled ? 'checked' : ''}> Activar los carros desde la app (necesita el puente)</label>`;
    if (!s.bridgeEnabled || !B) return `<section class="panel" id="bridge-panel"><h2>Control remoto de los carros</h2>${intro}${toggle}</section>`;

    const ready = B.status === 'on';
    const statusLine = ready
      ? `<div class="bridge-bar on"><span class="dot"></span>Conectado a ${esc(B.deviceName || 'el puente')}</div>
         <div class="row-end"><button class="btn small" data-action="bridge-disconnect">Desconectar</button></div>`
      : B.supported()
        ? `<div class="row-end"><button class="btn primary big" data-action="bridge-connect">${B.status === 'connecting' ? 'Conectando…' : 'Conectar puente'}</button></div>`
        : `<p class="notice warn-note">Este navegador no tiene Bluetooth. ${isIOS ? 'En iPhone abra la app en el navegador <b>Bluefy</b> (gratis en la App Store). Ojo: los datos no pasan solos; use Descargar respaldo y Restaurar respaldo.' : 'Use <b>Chrome</b>.'}</p>`;

    const options = (sel) =>
      `<option value="">Sin botón</option>` +
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `<option value="${n}" ${Number(sel) === n ? 'selected' : ''}>${slotLabel(n)}</option>`).join('');
    const rows = state.cars
      .filter((c) => c.active)
      .map((c) => {
        const b = Number(c.remoteSlot) || 0;
        const learned = b && ui.bridgeLearned[b];
        const badge = !b ? '' : !ready ? '' : learned ? '<span class="badge pay-pagado">Aprendido</span>' : '<span class="badge pay-pendiente">Sin aprender</span>';
        return `<li class="bridge-row">
          <span class="car-avatar small" style="--car:${esc(c.color)}">${CAR_SVG}</span>
          <strong>${esc(c.name)}</strong>
          <select data-change="car-slot" data-id="${c.id}" aria-label="Botón del control de ${esc(c.name)}">${options(b)}</select>
          ${badge}
          ${b && ready ? `<button class="btn small" data-action="bridge-learn" data-car="${c.id}">Aprender</button><button class="btn small soft" data-action="bridge-press" data-car="${c.id}">Probar</button>` : ''}
        </li>`;
      })
      .join('');

    return `<section class="panel" id="bridge-panel">
      <h2>Control remoto de los carros</h2>
      ${intro}${toggle}
      ${statusLine}
      <h3>Botón de cada carro</h3>
      <p class="sub">Elija qué botón del control enciende cada carro. Con el puente conectado, toque <b>Aprender</b> y oprima ese botón en el control, cerca del puente.</p>
      <ul class="bridge-list">${rows || '<li class="muted">Agregue primero sus carros.</li>'}</ul>
      <div class="settings-grid">
        <label class="field">Cronómetro de cada carro (minutos)<input type="number" min="1" step="1" data-change="bridge-cycle" value="${s.bridgeCycleMinutes}"></label>
        <label class="field">Espera antes de reactivar (segundos)<input type="number" min="0" step="1" data-change="bridge-margin" value="${s.bridgeMarginSeconds}"></label>
      </div>
      <p class="sub">Si alquilan más de ${s.bridgeCycleMinutes} minutos, el puente vuelve a encender el carro cuando su cronómetro termina (después de la espera).</p>
    </section>`;
  }

  function openLearnModal(car) {
    const b = Number(car.remoteSlot);
    openModal({
      title: esc(car.name),
      subtitle: 'Aprender botón del control',
      avatar: car.color,
      body: `<p class="big-text">Oprima y suelte el <b>${slotLabel(b)}</b> cerca del puente.</p>
        <p class="sub">Tiene 20 segundos. La luz del puente parpadea mientras espera.</p>
        <div class="learn-wait"><span class="spinner"></span>Esperando la señal…</div>`,
      actions: [{ value: 'cancel', label: 'Cerrar' }],
    });
    B.learn(b)
      .then((ok) => {
        if ($('#modal').open) $('#modal').close();
        if (ok) {
          ui.bridgeLearned[b] = true;
          toast(`¡Listo! El puente aprendió el botón de ${car.name}`);
        } else toast('No llegó ninguna señal. Acérquese al puente e intente otra vez.', 'warn');
        render();
      })
      .catch(() => {
        if ($('#modal').open) $('#modal').close();
        toast('El puente no respondió', 'warn');
      });
  }

  /** Todos los pagos son en efectivo y se cobran al momento. */
  const CASH = 'Efectivo';

  /** Medios de pago que se aceptan. */
  const PAY_METHODS = [CASH, 'Nequi'];

  /** Botones grandes: Efectivo, Nequi o Pago pendiente. */
  function payChoice({ allowLater = true, legend = '¿Cómo pagó?' } = {}) {
    const n = PAY_METHODS.length + (allowLater ? 1 : 0);
    return `<fieldset class="seg chips pay cols-${n}">
      <legend>${legend}</legend>
      ${PAY_METHODS.map((m, i) => `<label><input type="radio" name="pay" value="${esc(m)}" ${i === 0 ? 'checked' : ''}><span>${esc(m)}</span></label>`).join('')}
      ${allowLater ? '<label class="later"><input type="radio" name="pay" value="later"><span>Pago pendiente</span></label>' : ''}
    </fieldset>`;
  }
  function readPay(form) {
    const v = form.querySelector('[name=pay]:checked').value;
    return v === 'later' ? { payNow: false, method: CASH } : { payNow: true, method: v };
  }

  /** Olvida los avisos ya dados de un alquiler (al agregar tiempo o terminar). */
  function resetAlerts(id) {
    ui.silenced.delete(id);
    ui.notified.delete(id);
    ui.warned.delete(id);
    ui.lastSpoken.delete(id);
  }

  function applyTextSize() {
    const pct = C.TEXT_SIZES[state.settings.textSize] || 100;
    document.documentElement.style.fontSize = `${pct}%`;
  }

  function rangeLabel(from, to) {
    const fmt = (d) => {
      const [y, m, dd] = d.split('-').map(Number);
      return new Date(y, m - 1, dd).toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    };
    return from === to ? fmt(from) : `${fmt(from)} — ${fmt(to)}`;
  }

  function shiftDay(day, delta) {
    const t = C.noonOf(day) + delta * 24 * 60 * 60 * 1000;
    return C.dayKey(t);
  }

  const CAR_SVG = `<svg class="car-icon" viewBox="0 0 64 40" aria-hidden="true"><path d="M6 27 10 17q2-6 9-6h20q6 0 10 5l5 6 4 1q3 1 3 5v3H3v-3q0-1 3-1Z" fill="currentColor"/><path d="M18 15h10v7H14Zm14 0h7q3 0 6 7H32Z" fill="#fff" opacity=".85"/><circle cx="16" cy="32" r="6" fill="#26303b"/><circle cx="48" cy="32" r="6" fill="#26303b"/><circle cx="16" cy="32" r="2.4" fill="#cfd6de"/><circle cx="48" cy="32" r="2.4" fill="#cfd6de"/></svg>`;

  const ICONS = {
    kid1: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="4" fill="currentColor"/><path d="M4 21a8 8 0 0 1 16 0Z" fill="currentColor"/></svg>',
    kid2: '<svg class="ico ico-wide" viewBox="0 0 34 24" aria-hidden="true"><circle cx="11" cy="7" r="3.8" fill="currentColor"/><path d="M3 21a8 8 0 0 1 16 0Z" fill="currentColor"/><circle cx="24" cy="8.5" r="3.3" fill="currentColor" opacity=".75"/><path d="M17.6 21a6.9 6.9 0 0 1 13.4 0Z" fill="currentColor" opacity=".75"/></svg>',
    edit: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    close: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    plus: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    check: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>',
    mute: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4Z"/><path d="m22 9-6 6M16 9l6 6"/></svg>',
    user: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  };

  function carColorOf(r) {
    const car = state.cars.find((c) => c.id === r.carId);
    return car ? car.color : '#94a3b8';
  }

  /** Círculo con el carro en su color. */
  function carAvatar(color) {
    return `<span class="car-avatar" style="--car:${esc(color)}">${CAR_SVG}</span>`;
  }

  // ---------------------------------------------------------------- sonido y avisos
  let audioCtx = null;
  function unlockAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx && AC) audioCtx = new AC();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  }

  function beep() {
    if (!audioCtx) return;
    const t0 = audioCtx.currentTime;
    [0, 0.22, 0.44].forEach((d, i) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'square';
      o.frequency.value = i === 2 ? 1320 : 880;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.2, t0 + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.18);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0 + d);
      o.stop(t0 + d + 0.2);
    });
  }

  // Anuncios en voz alta (útil cuando nadie está mirando la pantalla).
  let voiceEs = null;
  let speechUnlocked = false;
  function pickVoice() {
    const voices = window.speechSynthesis.getVoices();
    voiceEs =
      voices.find((v) => /^es[-_](CO|419|MX|US)/i.test(v.lang)) || voices.find((v) => /^es/i.test(v.lang)) || null;
  }
  if ('speechSynthesis' in window) {
    pickVoice();
    window.speechSynthesis.onvoiceschanged = pickVoice;
  }

  function speak(text, { force = false } = {}) {
    if ((!state.settings.voice && !force) || !('speechSynthesis' in window)) return;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = voiceEs ? voiceEs.lang : 'es-CO';
      if (voiceEs) u.voice = voiceEs;
      u.rate = 0.9;
      u.volume = 1;
      window.speechSynthesis.speak(u);
    } catch (_) {
      /* sin voz disponible */
    }
  }

  function unlockSpeech() {
    // Algunos celulares solo permiten hablar después de que la persona toca la pantalla.
    if (speechUnlocked || !('speechSynthesis' in window)) return;
    speechUnlocked = true;
    try {
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(''));
    } catch (_) {
      /* nada */
    }
  }

  // ----- Notificaciones del navegador
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  /** Estado de los avisos: 'on' | 'off' | 'blocked' | 'ios-home' (iPhone sin agregar a inicio) | 'unsupported'. */
  function notifyStatus() {
    if (!('Notification' in window)) return isIOS && !isStandalone() ? 'ios-home' : 'unsupported';
    if (Notification.permission === 'granted') return 'on';
    if (Notification.permission === 'denied') return 'blocked';
    return 'off';
  }

  async function enableNotifications() {
    const st = notifyStatus();
    if (st === 'ios-home') return toast('Primero agregue la app a la pantalla de inicio (vea los pasos en Ajustes)', 'warn');
    if (st === 'unsupported') return toast('Este navegador no permite notificaciones', 'warn');
    if (st === 'blocked') return toast('Las notificaciones están bloqueadas. Actívelas en los ajustes del navegador', 'warn');
    try {
      const res = await Notification.requestPermission();
      if (res === 'granted') {
        toast('¡Notificaciones activadas!');
        showNotification('🔔 Carritos Kids', 'Así le llegarán los avisos de tiempo.', 'prueba');
      } else toast('No se activaron las notificaciones', 'warn');
    } catch (_) {
      toast('No se pudieron activar las notificaciones', 'warn');
    }
    render();
  }

  const NOTIFY_DISMISS_KEY = 'carritos-kids.notify-dismissed';
  function notifyDismissed() {
    try {
      return localStorage.getItem(NOTIFY_DISMISS_KEY) === '1';
    } catch (_) {
      return false;
    }
  }

  function askNotificationPermission() {
    // En iPhone solo se puede pedir con un toque directo en el botón; en otros, se pide al alquilar.
    if (!isIOS && notifyStatus() === 'off') Notification.requestPermission().catch(() => {});
  }

  function showNotification(title, body, tag) {
    if (notifyStatus() !== 'on') return;
    const opts = { body, tag, renotify: true, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', requireInteraction: true, vibrate: [300, 150, 300] };
    const fallback = () => {
      try {
        new Notification(title, opts);
      } catch (_) {
        /* algunos navegadores móviles solo permiten notificaciones desde el service worker */
      }
    };
    if (navigator.serviceWorker) {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => (reg ? reg.showNotification(title, opts) : fallback()))
        .catch(fallback);
    } else fallback();
  }

  function notifyExpired(r) {
    if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    showNotification(`⏰ ${r.carName}: se acabó el tiempo`, `${C.kidsLabel(r.kids)}${r.customer ? ' · ' + r.customer : ''}. Toque para ver.`, r.id);
  }

  function notifyWarn(r, minutes) {
    showNotification(`${r.carName}: ${minutes === 1 ? 'falta 1 minuto' : `faltan ${minutes} minutos`}`, 'Ya casi termina el tiempo.', r.id);
  }

  function notifyPanel() {
    const st = notifyStatus();
    const body = {
      on: `<p class="notice ok-note">✓ Las notificaciones están <b>activadas</b> en este celular.</p>
        <div class="row-end"><button class="btn" data-action="test-notify">Probar notificación</button></div>`,
      off: `<p class="sub">Le llega un aviso al celular cuando a un carro le falta poco y cuando se le acaba el tiempo.</p>
        <div class="row-end"><button class="btn primary big" data-action="enable-notify">🔔 Activar notificaciones</button></div>`,
      blocked: `<p class="notice warn-note">Las notificaciones están <b>bloqueadas</b>. Para activarlas: abra los ajustes del navegador o del celular, busque esta página (Carritos Kids) y permita las notificaciones.</p>`,
      'ios-home': `<p class="notice warn-note">En iPhone las notificaciones <b>solo funcionan si la app está en la pantalla de inicio</b>.</p>
        <ol class="steps">
          <li>Abra esta página en <b>Safari</b>.</li>
          <li>Toque el botón <b>Compartir</b> (el cuadrado con la flecha hacia arriba).</li>
          <li>Toque <b>Agregar a pantalla de inicio</b> y luego <b>Agregar</b>.</li>
          <li>Abra la app desde el ícono nuevo y vuelva aquí a <b>Ajustes</b> para activar las notificaciones.</li>
        </ol>
        <p class="sub">Sus datos no se pasan solos al ícono nuevo: antes descargue un respaldo aquí y restáurelo allá.</p>`,
      unsupported: `<p class="notice warn-note">Este navegador no permite notificaciones. Use Chrome (Android) o agregue la app a la pantalla de inicio (iPhone).</p>`,
    }[st];
    return `<section class="panel" id="notify-panel">
      <h2>Notificaciones</h2>
      ${body}
      <p class="sub">Importante: deje la app abierta en pantalla mientras haya carros andando. Si el celular se bloquea o cambia de app, el navegador puede pausar los avisos.</p>
    </section>`;
  }

  // Mantener la pantalla encendida mientras haya carros en pista.
  let wakeLock = null;
  let wakeLockPending = false;
  function syncWakeLock(hasActive) {
    if (!('wakeLock' in navigator)) return;
    if (hasActive && !wakeLock && !wakeLockPending && document.visibilityState === 'visible') {
      wakeLockPending = true;
      navigator.wakeLock
        .request('screen')
        .then((lock) => {
          wakeLock = lock;
          lock.addEventListener('release', () => (wakeLock = null));
        })
        .catch(() => {})
        .finally(() => (wakeLockPending = false));
    } else if (!hasActive && wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
  }

  // ---------------------------------------------------------------- cronómetro
  function tick() {
    const now = Date.now();
    const clock = new Date(now).toLocaleString('es-CO', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    $('#clock').textContent = clock.charAt(0).toUpperCase() + clock.slice(1);

    let ring = false;
    const expiredList = [];
    const warnList = [];
    const active = activeRentals();
    for (const r of active) {
      const t = C.timeStatus(r, now, state.settings);
      const expired = t.state === 'expired';
      if (expired) {
        expiredList.push({ r, t });
        if (!ui.silenced.has(r.id)) ring = true;
        if (!ui.notified.has(r.id)) {
          ui.notified.add(r.id);
          ui.lastSpoken.set(r.id, now);
          notifyExpired(r);
          speak(`Se acabó el tiempo de ${r.carName}`);
        } else if (!ui.silenced.has(r.id) && now - (ui.lastSpoken.get(r.id) || 0) > 30000) {
          ui.lastSpoken.set(r.id, now);
          speak(`${r.carName}: se acabó el tiempo`);
        }
      } else if (t.state === 'warn') {
        warnList.push({ r, t });
        if (!ui.warned.has(r.id)) {
          ui.warned.add(r.id);
          const m = Math.max(1, Math.ceil(t.remainingMs / 60000));
          speak(`A ${r.carName} le ${m === 1 ? 'falta un minuto' : `faltan ${m} minutos`}`);
          notifyWarn(r, m);
        }
      }
      const card = document.querySelector(`[data-rental="${r.id}"]`);
      if (!card) continue;
      card.querySelector('[data-role=time]').textContent = C.formatClock(t.remainingMs);
      card.querySelector('[data-role=label]').textContent = expired ? '¡Se pasó del tiempo!' : t.state === 'warn' ? 'Ya casi termina' : 'Le quedan';
      card.querySelector('[data-role=bar]').style.width = `${Math.round(t.progress * 100)}%`;
      card.classList.toggle('warn', t.state === 'warn');
      card.classList.toggle('expired', expired);
      card.classList.toggle('silenced', ui.silenced.has(r.id));
    }
    updateAlertBar(expiredList, warnList);
    document.title = expiredList.length ? `⏰ (${expiredList.length}) ¡Se acabó el tiempo! · ${BASE_TITLE}` : BASE_TITLE;
    if (ring && state.settings.sound && now - ui.lastBeep > 8000) {
      ui.lastBeep = now;
      beep();
    }
    syncWakeLock(active.length > 0);
  }

  /** Barra fija arriba que avisa, en cualquier pantalla, qué carro se pasó o está por terminar. */
  function updateAlertBar(expiredList, warnList) {
    const bar = $('#alertBar');
    const list = expiredList.length ? expiredList : warnList;
    if (!list.length) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    bar.classList.toggle('expired', expiredList.length > 0);
    const names = list.map(({ r, t }) => `${r.carName} (${C.formatClock(t.remainingMs)})`).join(' · ');
    $('[data-role=alert-title]', bar).textContent = expiredList.length ? '⏰ SE ACABÓ EL TIEMPO' : '⌛ POR TERMINAR';
    $('[data-role=alert-text]', bar).textContent = names;
    $('[data-role=alert-go]', bar).hidden = ui.view === 'pista' && window.scrollY < 120;
  }

  // ---------------------------------------------------------------- render
  function render() {
    applyTextSize();
    $('#bizName').textContent = state.settings.businessName;
    $$('[data-view]').forEach((b) => {
      if (b.dataset.view === ui.view) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    const views = { pista: viewPista, registro: viewRegistro, contabilidad: viewContabilidad, ajustes: viewAjustes };
    $('#main').innerHTML = views[ui.view]();
    renderHeaderTotals();
    tick();
  }

  function renderHeaderTotals() {
    const rep = C.report(state, today(), today());
    $('#headerTotals').innerHTML = `<span>Producido hoy</span><strong>${money(rep.produced)}</strong>`;
  }

  function kpi(label, value, kind = '', hint = '') {
    return `<div class="kpi ${kind}"><span class="kpi-label">${label}</span><strong class="kpi-value">${value}</strong>${hint ? `<span class="kpi-hint">${hint}</span>` : ''}</div>`;
  }

  // ----- Pista
  function viewPista() {
    const s = state.settings;
    const { busy, free } = C.trackOrder(state);
    const rep = C.report(state, today(), today());
    const cashToday = rep.cashCollected;
    const nequiToday = rep.byMethod.Nequi || 0;
    const strip = `<section class="kpis four" aria-label="Recibido hoy">
      ${kpi('💵 Efectivo hoy', money(cashToday), 'good')}
      ${kpi('📱 Nequi hoy', money(nequiToday), 'nequi')}
      ${kpi('Total recibido', money(rep.collected), '', `${rep.rides} ${rep.rides === 1 ? 'alquiler' : 'alquileres'}`)}
      ${rep.pendingFromPeriod ? kpi('Le deben hoy', money(rep.pendingFromPeriod), 'bad') : kpi('Carros en uso', busy.length)}
    </section>`;
    const backupNote = C.needsBackup(state)
      ? `<section class="notice warn-note"><p><strong>Guarde una copia de los datos.</strong> Hay alquileres de días anteriores sin copia de seguridad.</p><button class="btn warn big" data-action="backup">Descargar copia</button></section>`
      : '';
    const nst = notifyStatus();
    const notifyNote =
      (nst === 'off' || nst === 'ios-home') && !notifyDismissed() && state.cars.some((c) => c.active)
        ? `<section class="notice help"><p><strong>🔔 ¿Quiere que el celular le avise cuando se acabe el tiempo?</strong></p>
            <div class="toolbar wrap">
              ${nst === 'off' ? '<button class="btn primary big" data-action="enable-notify">Activar notificaciones</button>' : '<button class="btn primary big" data-action="notify-howto">Ver cómo activarlas</button>'}
              <button class="btn big" data-action="notify-dismiss">Ahora no</button>
            </div></section>`
        : '';
    if (!state.cars.some((c) => c.active)) {
      return `${backupNote}<section class="panel welcome">
        ${CAR_SVG}
        <h2>Agregue sus carros</h2>
        <p class="sub">Registre cada carro con su nombre (por ejemplo: Rayo McQueen, Ferrari rojo, Jeep rosado) para llevar el tiempo y lo producido por cada uno.</p>
        <button class="btn primary big" data-action="car-new">+ Agregar carro</button>
      </section>`;
    }
    const help =
      rep.rides === 0 && !busy.length
        ? `<section class="notice help">
          <h2>Cómo se usa</h2>
          <ol>
            <li>En un carro libre toque <b>1 niño</b> o <b>2 niños</b>.</li>
            <li>Elija el tiempo y cómo pagó (Efectivo, Nequi o pendiente). Toque <b>Empezar</b>.</li>
            <li>Cuando suene la alarma, toque <b>Terminar</b>.</li>
          </ol>
          <p class="sub">El carro al que le queda menos tiempo siempre aparece de primero.</p>
        </section>`
        : '';
    const busyHtml = busy.length
      ? `<h2 class="section-title">En uso <span class="count">${busy.length}</span><small>Arriba el que termina primero</small></h2>
        <section class="car-grid">${busy.map(({ car, rental }) => busyCard(car, rental)).join('')}</section>`
      : '';
    const freeHtml = `<h2 class="section-title">Libres <span class="count">${free.length}</span><small>Precio por cada ${s.blockMinutes} minutos</small></h2>
      <section class="car-grid">${free.map(freeCard).join('')}
        <button class="car-card add-tile" data-action="car-new">${ICONS.plus}Agregar carro</button>
      </section>`;
    return `${backupNote}${bridgeBar()}${notifyNote}${strip}${help}${busyHtml}${freeHtml}`;
  }

  function freeCard(car) {
    const s = state.settings;
    return `<article class="car-card free" style="--car:${esc(car.color)}">
      <header class="card-head">
        ${carAvatar(car.color)}
        <div class="card-title"><h3>${esc(car.name)}</h3><span class="card-sub status-free">Libre</span></div>
        <button class="icon-btn edit" data-action="car-edit" data-id="${car.id}" aria-label="Editar ${esc(car.name)}" title="Cambiar nombre o color">${ICONS.edit}</button>
      </header>
      <div class="quick-rent">
        <button class="rent-btn" data-action="rent" data-car="${car.id}" data-kids="1">
          ${ICONS.kid1}<span class="rent-kids">1 niño</span><span class="rent-price">${money(s.prices[1])}</span>
        </button>
        <button class="rent-btn" data-action="rent" data-car="${car.id}" data-kids="2">
          ${ICONS.kid2}<span class="rent-kids">2 niños</span><span class="rent-price">${money(s.prices[2])}</span>
        </button>
      </div>
    </article>`;
  }

  function busyCard(car, r) {
    const s = state.settings;
    const t = C.rentalTotals(r);
    const pay =
      t.balance > 0
        ? `<span class="pay-pill owes">Debe ${money(t.balance)}</span>`
        : `<span class="pay-pill paid">${ICONS.check}Pagó</span>`;
    return `<article class="car-card busy" data-rental="${r.id}" style="--car:${esc(car.color)}">
      <header class="card-head">
        ${carAvatar(car.color)}
        <div class="card-title"><h3>${esc(car.name)}</h3><span class="card-sub">${C.kidsLabel(r.kids)} · ${r.minutes} min</span></div>
        ${pay}
      </header>
      <div class="timer">
        <span class="timer-label" data-role="label">Le quedan</span>
        <span data-role="time" class="time">--:--</span>
        <span class="ends">Termina a las <b>${C.formatTime(C.endAt(r))}</b></span>
      </div>
      <div class="bar" aria-hidden="true"><span data-role="bar"></span></div>
      ${r.customer ? `<p class="customer">${ICONS.user}${esc(r.customer)}</p>` : ''}
      ${bridgeOn() && slotOf(car.id) ? `<button class="link-btn bridge-press" data-action="bridge-press" data-car="${car.id}">📡 Oprimir botón del carro</button>` : ''}
      <div class="card-actions">
        <button class="btn danger big btn-silence" data-action="silence" data-id="${r.id}">${ICONS.mute}Callar alarma</button>
        ${t.balance > 0 ? `<button class="btn warn big span-2" data-action="charge" data-id="${r.id}">Cobrar ${money(t.balance)}</button>` : ''}
        <button class="btn soft big" data-action="extend" data-id="${r.id}">+ ${s.blockMinutes} min</button>
        <button class="btn primary big" data-action="finish" data-id="${r.id}">Terminar</button>
      </div>
    </article>`;
  }

  // ----- Registro
  function rentalRow(r, opts = {}) {
    const t = C.rentalTotals(r);
    const cancelled = r.status === 'cancelled';
    const payBadge = cancelled ? '' : `<span class="badge pay-${t.payStatus}">${C.PAY_STATUS_LABELS[t.payStatus]}</span>`;
    return `<tr class="${cancelled ? 'muted' : ''}">
      ${opts.showDay ? `<td>${r.startAt ? C.dayKey(r.startAt) : ''}</td>` : ''}
      <td>${C.formatTime(r.startAt)}</td>
      <td>${esc(r.carName)}</td>
      <td class="num">${r.kids}</td>
      <td class="num">${r.minutes} min</td>
      <td>${esc(r.customer) || '<span class="muted">—</span>'}</td>
      <td class="num">${cancelled ? '—' : money(t.charged)}</td>
      <td class="num">${cancelled ? '—' : money(t.paid)}</td>
      <td class="num ${t.balance > 0 && !cancelled ? 'bad' : ''}">${cancelled ? '—' : money(Math.max(0, t.balance))}</td>
      <td><span class="status s-${r.status}">${C.STATUS_LABELS[r.status]}</span> ${payBadge}</td>
      <td class="actions">
        ${!cancelled && t.balance > 0 ? `<button class="btn small warn" data-action="charge" data-id="${r.id}">Cobrar</button>` : ''}
        <button class="btn small" data-action="detail" data-id="${r.id}">Ver</button>
      </td>
    </tr>`;
  }

  function rentalTable(list, opts = {}) {
    return `<div class="table-wrap"><table class="table">
      <thead><tr>
        ${opts.showDay ? '<th>Día</th>' : ''}
        <th>Hora</th><th>Carro</th><th class="num">Niños</th><th class="num">Tiempo</th><th>Cliente</th>
        <th class="num">Total</th><th class="num">Pagado</th><th class="num">Saldo</th><th>Estado</th><th></th>
      </tr></thead>
      <tbody>${list.map((r) => rentalRow(r, opts)).join('')}</tbody>
    </table></div>`;
  }

  function viewRegistro() {
    const day = ui.regDay;
    const list = state.rentals.filter((r) => C.dayKey(r.startAt) === day).sort((a, b) => b.startAt - a.startAt);
    const pending = state.rentals
      .filter((r) => r.status !== 'cancelled' && C.rentalTotals(r).balance > 0)
      .sort((a, b) => a.startAt - b.startAt);
    const pendingTotal = C.sum(pending, (r) => C.rentalTotals(r).balance);
    const rep = C.report(state, day, day);
    return `
    <section class="panel">
      <div class="panel-head">
        <h2>Registro de alquileres</h2>
        <div class="toolbar">
          <button class="btn small" data-action="reg-shift" data-delta="-1" aria-label="Día anterior">‹</button>
          <input type="date" value="${day}" data-change="regDay" aria-label="Día">
          <button class="btn small" data-action="reg-shift" data-delta="1" aria-label="Día siguiente">›</button>
          <button class="btn small" data-action="export-rentals">Exportar CSV</button>
        </div>
      </div>
      <p class="sub">${rangeLabel(day, day)} · ${rep.rides} viajes · ${rep.kids} niños · ${rep.minutes} minutos · producido ${money(rep.produced)}</p>
      ${list.length ? rentalTable(list) : '<p class="empty">No hay alquileres registrados este día.</p>'}
    </section>
    <section class="panel">
      <div class="panel-head">
        <h2>Cartera pendiente</h2>
        <strong class="${pendingTotal ? 'bad' : ''}">${money(pendingTotal)}</strong>
      </div>
      <p class="sub">Alquileres que aún no han pagado completo, de cualquier día.</p>
      ${pending.length ? rentalTable(pending, { showDay: true }) : '<p class="empty">Todo está cobrado.</p>'}
    </section>`;
  }

  // ----- Contabilidad
  function simpleTable(head, rows, foot) {
    return `<div class="table-wrap"><table class="table compact">
      <thead><tr>${head.map((h, i) => `<th class="${i ? 'num' : ''}">${h}</th>`).join('')}</tr></thead>
      <tbody>${rows.length ? rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i ? 'num' : ''}">${c}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${head.length}" class="muted">Sin movimientos</td></tr>`}</tbody>
      ${foot ? `<tfoot><tr>${foot.map((c, i) => `<td class="${i ? 'num' : ''}">${c}</td>`).join('')}</tr></tfoot>` : ''}
    </table></div>`;
  }

  function viewContabilidad() {
    const { from, to } = ui;
    const single = from === to;
    const rep = C.report(state, from, to);
    const entries = C.journal(state, from, to);
    const led = C.ledger(entries);

    const methodRows = Object.entries(rep.byMethod)
      .sort((a, b) => b[1] - a[1])
      .map(([m, v]) => [esc(m), money(v)]);
    const carRows = Object.values(rep.byCar)
      .sort((a, b) => (b.produced || 0) - (a.produced || 0))
      .map((c) => [esc(c.name), c.rides || 0, `${c.minutes || 0} min`, money(c.produced || 0)]);
    const kidsRows = [1, 2].map((k) => [C.kidsLabel(k), rep.byKids[k].rides, money(rep.byKids[k].produced)]);
    const dayRows = Object.entries(rep.byDay)
      .filter(([, d]) => d.produced || d.collected || d.expenses || d.rides)
      .map(([d, v]) => [d, v.rides || 0, money(v.produced || 0), money(v.collected || 0), money(v.expenses || 0), money((v.produced || 0) - (v.expenses || 0))]);

    const expenseLines = Object.entries(rep.expensesByCategory).map(
      ([cat, v]) => `<tr><td>(−) ${esc(C.expenseCategory(cat).name)}</td><td class="num">${money(-v)}</td></tr>`
    );

    const cash = rep.cash;
    const closureHtml = single
      ? `<section class="panel no-break">
        <div class="panel-head"><h2>Cierre de caja (efectivo)</h2>${cash.closedAt ? `<span class="badge pay-pagado">Cerrada ${C.formatTime(cash.closedAt)}</span>` : '<span class="badge pay-pendiente">Abierta</span>'}</div>
        <div class="cash-grid" data-cash>
          <label class="field">Base inicial de caja<input type="text" inputmode="numeric" name="openingCash" value="${cash.opening || ''}" placeholder="0" data-input="cash"></label>
          <div class="cash-line"><span>(+) Efectivo recibido</span><strong>${money(cash.cashIn)}</strong></div>
          <div class="cash-line"><span>(−) Gastos pagados en efectivo</span><strong>${money(-cash.cashOut)}</strong></div>
          <div class="cash-line total"><span>(=) Efectivo que debe haber</span><strong data-role="expected">${money(cash.expected)}</strong></div>
          <label class="field">Efectivo contado<input type="text" inputmode="numeric" name="countedCash" value="${cash.counted === null ? '' : cash.counted}" placeholder="Cuente el dinero" data-input="cash"></label>
          <div class="cash-line total"><span>Diferencia</span><strong data-role="diff">${cash.diff === null ? '—' : diffLabel(cash.diff)}</strong></div>
          <label class="field wide">Observaciones<input type="text" name="notes" value="${esc(cash.notes)}" maxlength="140"></label>
        </div>
        <div class="row-end no-print"><button class="btn primary" data-action="save-closure">Guardar cierre de caja</button></div>
        <p class="sub">Digital (Nequi, Daviplata, transferencias, tarjeta) del día: <strong>${money(rep.digitalCollected)}</strong></p>
      </section>`
      : '';

    return `
    <section class="panel no-print">
      <div class="toolbar wrap">
        <label class="inline">Desde <input type="date" value="${from}" data-change="from"></label>
        <label class="inline">Hasta <input type="date" value="${to}" data-change="to"></label>
        <button class="btn small" data-action="range" data-range="today">Hoy</button>
        <button class="btn small" data-action="range" data-range="yesterday">Ayer</button>
        <button class="btn small" data-action="range" data-range="week">7 días</button>
        <button class="btn small" data-action="range" data-range="month">Este mes</button>
        <span class="spacer"></span>
        <button class="btn small" data-action="add-expense">+ Registrar gasto</button>
        <button class="btn small" data-action="export-journal">Libro diario CSV</button>
        <button class="btn small" data-action="print">Imprimir</button>
      </div>
    </section>

    <h2 class="report-title">Reporte contable · ${esc(state.settings.businessName)}<small>${rangeLabel(from, to)}</small></h2>

    <section class="kpis">
      ${kpi('Producido (ventas)', money(rep.produced), '', `${rep.rides} viajes · ${C.kidsLabel(rep.kids)}`)}
      ${kpi('Recaudado', money(rep.collected), 'good', `Efectivo ${money(rep.cashCollected)} · Digital ${money(rep.digitalCollected)}`)}
      ${kpi('Por cobrar', money(rep.pendingFromPeriod), rep.pendingFromPeriod ? 'bad' : '', `Cartera total ${money(rep.receivablesTotal)}`)}
      ${kpi('Gastos', money(rep.expensesTotal), '', `${rep.expenses.length} registros`)}
      ${kpi('Utilidad neta', money(rep.netIncome), rep.netIncome >= 0 ? 'good' : 'bad', `Flujo de caja ${money(rep.cashFlow)}`)}
    </section>

    <div class="grid-2">
      <section class="panel no-break">
        <h2>Estado de resultados</h2>
        <div class="table-wrap"><table class="table compact">
          <tbody>
            <tr><td>Ingresos por alquiler</td><td class="num">${money(rep.produced)}</td></tr>
            <tr class="muted"><td>&nbsp;&nbsp;Alquileres</td><td class="num">${money(rep.byChargeType.base || 0)}</td></tr>
            <tr class="muted"><td>&nbsp;&nbsp;Tiempo adicional</td><td class="num">${money(rep.byChargeType.extension || 0)}</td></tr>
            ${rep.byChargeType.overtime ? `<tr class="muted"><td>&nbsp;&nbsp;Tiempo extra cobrado</td><td class="num">${money(rep.byChargeType.overtime)}</td></tr>` : ''}
            ${expenseLines.join('')}
            ${rep.writeOffs ? `<tr><td>(−) Clientes que no pagaron</td><td class="num">${money(-rep.writeOffs)}</td></tr>` : ''}
            ${rep.cashAdjust ? `<tr><td>(${rep.cashAdjust > 0 ? '+' : '−'}) ${rep.cashAdjust > 0 ? 'Sobrante' : 'Faltante'} de caja</td><td class="num">${money(rep.cashAdjust)}</td></tr>` : ''}
          </tbody>
          <tfoot><tr><td>Utilidad neta</td><td class="num">${money(rep.netIncome)}</td></tr></tfoot>
        </table></div>
        ${rep.collectedFromPrevious ? `<p class="sub">Incluye ${money(rep.collectedFromPrevious)} recaudados de deudas de días anteriores.</p>` : ''}
      </section>
      <section class="panel no-break">
        ${methodRows.length > 1 ? `<h2>Recaudo por medio de pago</h2>${simpleTable(['Medio', 'Valor'], methodRows, ['Total', money(rep.collected)])}` : ''}
        <h2>Por número de niños</h2>
        ${simpleTable(['Tipo', 'Viajes', 'Producido'], kidsRows)}
      </section>
    </div>

    <section class="panel no-break">
      <h2>Producido por carro</h2>
      ${simpleTable(['Carro', 'Viajes', 'Tiempo', 'Producido'], carRows, ['Total', rep.rides, `${rep.minutes} min`, money(rep.produced)])}
    </section>

    ${!single ? `<section class="panel no-break"><h2>Producido por día</h2>${simpleTable(['Día', 'Viajes', 'Producido', 'Recaudado', 'Gastos', 'Utilidad'], dayRows)}</section>` : ''}

    ${closureHtml}

    <section class="panel">
      <div class="panel-head"><h2>Gastos</h2><button class="btn small no-print" data-action="add-expense">+ Registrar gasto</button></div>
      ${
        rep.expenses.length
          ? `<div class="table-wrap"><table class="table compact">
          <thead><tr><th>Fecha</th><th>Concepto</th><th>Categoría</th><th>Medio</th><th class="num">Valor</th><th class="no-print"></th></tr></thead>
          <tbody>${rep.expenses
            .slice()
            .sort((a, b) => a.at - b.at)
            .map(
              (e) => `<tr><td>${C.dayKey(e.at)} ${C.formatTime(e.at)}</td><td>${esc(e.concept)}</td><td>${esc(C.expenseCategory(e.category).name)}</td><td>${esc(e.method)}</td><td class="num">${money(e.amount)}</td><td class="no-print actions"><button class="btn small danger" data-action="delete-expense" data-id="${e.id}">Eliminar</button></td></tr>`
            )
            .join('')}</tbody>
          <tfoot><tr><td colspan="4">Total gastos</td><td class="num">${money(rep.expensesTotal)}</td><td class="no-print"></td></tr></tfoot>
        </table></div>`
          : '<p class="empty">No hay gastos registrados.</p>'
      }
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Libro diario</h2><span class="sub">${entries.length} asientos · partida doble</span></div>
      ${
        entries.length
          ? `<div class="table-wrap"><table class="table compact journal">
          <thead><tr><th>N°</th><th>Fecha</th><th>Descripción</th><th>Cuenta</th><th class="num">Débito</th><th class="num">Crédito</th></tr></thead>
          ${entries
            .map(
              (e) => `<tbody class="entry">${e.lines
                .map(
                  (l, i) => `<tr>
                  ${i === 0 ? `<td rowspan="${e.lines.length}">${e.number}</td><td rowspan="${e.lines.length}">${e.day} ${C.formatTime(e.at)}<br><small class="muted">${esc(e.ref)}</small></td><td rowspan="${e.lines.length}">${esc(e.description)}</td>` : ''}
                  <td class="${l.credit ? 'indent' : ''}">${esc(l.code)} ${esc(l.name)}</td>
                  <td class="num">${l.debit ? money(l.debit) : ''}</td>
                  <td class="num">${l.credit ? money(l.credit) : ''}</td>
                </tr>`
                )
                .join('')}</tbody>`
            )
            .join('')}
          <tfoot><tr><td colspan="4">Sumas iguales</td><td class="num">${money(led.totalDebit)}</td><td class="num">${money(led.totalCredit)}</td></tr></tfoot>
        </table></div>`
          : '<p class="empty">Sin asientos en este periodo.</p>'
      }
    </section>

    <section class="panel no-break">
      <h2>Balance de comprobación</h2>
      ${simpleTable(
        ['Cuenta', 'Débitos', 'Créditos', 'Saldo'],
        led.accounts.map((a) => [`${esc(a.code)} ${esc(a.name)}`, money(a.debit), money(a.credit), money(a.balance)]),
        ['Totales', money(led.totalDebit), money(led.totalCredit), led.totalDebit === led.totalCredit ? 'Cuadra ✓' : 'No cuadra']
      )}
    </section>`;
  }

  function diffLabel(diff) {
    if (diff === 0) return 'Cuadra ✓';
    return diff > 0 ? `Sobra ${money(diff)}` : `Falta ${money(-diff)}`;
  }

  // ----- Ajustes
  function viewAjustes() {
    const s = state.settings;
    const carRows = state.cars
      .map((c) => {
        const busy = activeRentals().some((r) => r.carId === c.id);
        return `<li class="car-row ${c.active ? '' : 'muted'}">
          <input type="color" value="${esc(c.color)}" data-change="car-color" data-id="${c.id}" aria-label="Color de ${esc(c.name)}">
          <input type="text" value="${esc(c.name)}" maxlength="${C.CAR_NAME_MAX}" data-change="car-name" data-id="${c.id}" aria-label="Nombre del carro">
          ${busy ? '<span class="badge pay-parcial">En pista</span>' : ''}
          ${
            c.active
              ? `<button class="btn small" data-action="car-toggle" data-id="${c.id}" ${busy ? 'disabled' : ''}>Desactivar</button>`
              : `<button class="btn small" data-action="car-toggle" data-id="${c.id}">Activar</button>`
          }
          <button class="btn small danger" data-action="car-delete" data-id="${c.id}" ${busy ? 'disabled' : ''}>Eliminar</button>
        </li>`;
      })
      .join('');

    return `
    <section class="panel">
      <h2>Carros</h2>
      <p class="sub">Escribe el nombre de cada carro. Puedes cambiar el nombre o el color tocándolo.</p>
      <ul class="car-list">${carRows || '<li class="muted">Todavía no hay carros. Agrega el primero abajo.</li>'}</ul>
      <form class="add-car" data-submit="car-add" novalidate>
        <input type="color" name="color" value="${C.nextCarColor(state)}" aria-label="Color del nuevo carro">
        <input type="text" name="name" placeholder="Nombre del carro (ej. Rayo McQueen)" maxlength="${C.CAR_NAME_MAX}" autocomplete="off" required>
        <button type="submit" class="btn primary">Agregar carro</button>
      </form>
    </section>

    <section class="panel">
      <h2>Precios y tiempos</h2>
      <form id="settingsForm" class="settings-grid" onsubmit="return false">
        <label class="field">Nombre del negocio<input name="businessName" value="${esc(s.businessName)}" maxlength="40"></label>
        <label class="field">Precio 1 niño (por bloque)<input name="price1" inputmode="numeric" value="${s.prices[1]}"></label>
        <label class="field">Precio 2 niños (por bloque)<input name="price2" inputmode="numeric" value="${s.prices[2]}"></label>
        <label class="field">Minutos por bloque<input name="blockMinutes" type="number" min="1" value="${s.blockMinutes}"></label>
        <label class="field">Tiempo mínimo (min)<input name="minMinutes" type="number" min="1" value="${s.minMinutes}"></label>
        <label class="field">Opciones de tiempo (min, separadas por coma)<input name="durationOptions" value="${s.durationOptions.join(', ')}"></label>
        <label class="field">Avisar cuando falten (minutos)<input name="warnMinutes" type="number" min="0" step="0.5" value="${s.warnSeconds / 60}"></label>
        <label class="field">Tamaño de la letra<select name="textSize">
          <option value="normal" ${s.textSize === 'normal' ? 'selected' : ''}>Normal</option>
          <option value="grande" ${s.textSize === 'grande' ? 'selected' : ''}>Grande</option>
          <option value="muy-grande" ${s.textSize === 'muy-grande' ? 'selected' : ''}>Muy grande</option>
        </select></label>
        <label class="check"><input type="checkbox" name="sound" ${s.sound ? 'checked' : ''}> Sonar alarma cuando se acaba el tiempo</label>
        <label class="check"><input type="checkbox" name="voice" ${s.voice ? 'checked' : ''}> Avisar con voz ("Se acabó el tiempo de…")</label>
      </form>
      <div class="row-end">
        <button class="btn" data-action="test-sound">Probar alarma y voz</button>
        <button class="btn primary" data-action="save-settings">Guardar ajustes</button>
      </div>
    </section>

    ${notifyPanel()}

    ${bridgePanel()}

    <section class="panel">
      <h2>Respaldo de datos</h2>
      <p class="sub">Los datos se guardan en este dispositivo. Descarga un respaldo con frecuencia (por ejemplo, al cerrar cada día).</p>
      <div class="toolbar wrap">
        <button class="btn primary" data-action="backup">Descargar respaldo</button>
        <label class="btn">Restaurar respaldo<input type="file" accept="application/json,.json" data-change="restore" hidden></label>
        <span class="spacer"></span>
        <button class="btn danger" data-action="wipe">Borrar todos los datos</button>
      </div>
    </section>

    <section class="panel">
      <h2>Actualizar la app</h2>
      <p class="sub">La app se actualiza sola cuando hay internet. Si cree que no tiene lo último, toque el botón. Sus datos no se borran.</p>
      <div class="toolbar wrap">
        <button class="btn primary" data-action="update-app">Actualizar ahora</button>
        <span class="sub">Versión ${APP_VERSION}</span>
      </div>
    </section>`;
  }

  // ---------------------------------------------------------------- modal
  function openModal({ title, subtitle, avatar, body, actions, onAction, onInput, onClose }) {
    const dlg = $('#modal');
    const form = $('#modalForm');
    if (dlg.open) dlg.close();
    form.innerHTML = `
      <header class="modal-head">
        ${avatar ? carAvatar(avatar) : ''}
        <div class="modal-title"><h2 id="modalTitle">${title}</h2>${subtitle ? `<span>${subtitle}</span>` : ''}</div>
        <button type="button" class="icon-btn close-btn" data-close aria-label="Cerrar">${ICONS.close}</button>
      </header>
      <div class="modal-body" tabindex="-1" autofocus>${body}</div>
      <footer class="modal-actions">${actions
        .map((a) =>
          a.value === 'cancel'
            ? `<button type="button" class="btn" data-close>${a.label}</button>`
            : `<button type="submit" value="${a.value}" class="btn ${a.kind || ''}">${a.label}</button>`
        )
        .join('')}</footer>`;
    let closedByAction = false;
    const close = () => dlg.open && dlg.close();
    form.onsubmit = (e) => {
      e.preventDefault();
      const value = e.submitter ? e.submitter.value : actions.find((a) => a.value !== 'cancel').value;
      const result = onAction ? onAction(value, form) : true;
      if (result !== false) {
        closedByAction = true;
        close();
      }
    };
    form.oninput = () => onInput && onInput(form);
    form.onchange = () => onInput && onInput(form);
    $$('[data-close]', form).forEach((b) => (b.onclick = close));
    dlg.onclose = () => {
      if (dlg.open) return; // evento atrasado de un modal anterior
      if (!closedByAction && onClose) onClose();
    };
    dlg.showModal();
    if (onInput) onInput(form);
    const first = form.querySelector('.modal-body input:not([type=radio]):not([hidden]), .modal-body select');
    if (first && window.matchMedia('(pointer: fine)').matches) first.focus();
  }

  // ----- Alquilar
  function openRentModal(car, kidsPreset = 1) {
    const s = state.settings;
    const opts = s.durationOptions.filter((m) => m >= s.minMinutes && m % s.blockMinutes === 0);
    const body = `
      <fieldset class="seg kids">
        <legend>¿Cuántos niños se montan?</legend>
        <label><input type="radio" name="kids" value="1" ${kidsPreset === 1 ? 'checked' : ''}><span>${ICONS.kid1}1 niño<b>${money(s.prices[1])}</b><small>cada ${s.blockMinutes} min</small></span></label>
        <label><input type="radio" name="kids" value="2" ${kidsPreset === 2 ? 'checked' : ''}><span>${ICONS.kid2}2 niños<b>${money(s.prices[2])}</b><small>cada ${s.blockMinutes} min</small></span></label>
      </fieldset>
      <fieldset class="seg chips">
        <legend>¿Cuánto tiempo?</legend>
        ${opts.map((m, i) => `<label><input type="radio" name="minutesOpt" value="${m}" ${i === 0 ? 'checked' : ''}><span>${m} min</span></label>`).join('')}
        <label><input type="radio" name="minutesOpt" value="custom"><span>Otro</span></label>
      </fieldset>
      <label class="field" data-show="custom" hidden>Minutos (mínimo ${s.minMinutes}, de ${s.blockMinutes} en ${s.blockMinutes})
        <input type="number" name="minutesCustom" min="${s.minMinutes}" step="${s.blockMinutes}" value="${s.minMinutes}">
      </label>
      ${payChoice()}
      <details class="optional">
        <summary>${ICONS.plus}Anotar nombre del niño <small>(opcional)</small></summary>
        <label class="field">Nombre del niño o acudiente<input name="customer" maxlength="60" autocomplete="off"></label>
      </details>
      <div class="total-row"><div><span>Total</span><small data-role="detail"></small></div><strong data-role="total">—</strong></div>`;

    const read = (form) => {
      const f = form.elements;
      const opt = form.querySelector('[name=minutesOpt]:checked').value;
      const minutes = opt === 'custom' ? Number(f.minutesCustom.value) : Number(opt);
      return {
        kids: Number(form.querySelector('[name=kids]:checked').value),
        minutes,
        custom: opt === 'custom',
        ...readPay(form),
        customer: f.customer.value,
      };
    };

    openModal({
      title: esc(car.name),
      subtitle: 'Nuevo alquiler',
      avatar: car.color,
      body,
      actions: [
        { value: 'cancel', label: 'Cancelar' },
        { value: 'start', label: 'Empezar', kind: 'primary' },
      ],
      onInput(form) {
        const v = read(form);
        form.querySelector('[data-show=custom]').hidden = !v.custom;
        let text = '—';
        let detail = '';
        try {
          C.validateMinutes(v.minutes, s);
          text = money(C.priceFor(v.kids, v.minutes, s));
          detail = `${C.kidsLabel(v.kids)} · ${v.minutes} min · ${v.payNow ? 'pagó con ' + v.method : 'pago pendiente'}`;
        } catch (err) {
          detail = err.message;
        }
        form.querySelector('[data-role=total]').textContent = text;
        form.querySelector('[data-role=detail]').textContent = detail;
        form.querySelector('button[value=start]').textContent = text === '—' ? 'Empezar' : `Empezar · ${text}`;
      },
      onAction(value, form) {
        const v = read(form);
        unlockAudio();
        unlockSpeech();
        askNotificationPermission();
        return attempt(() => {
          if (activeRentals().some((r) => r.carId === car.id)) throw new Error('Este carro ya está en pista');
          const r = C.createRental({ car, settings: s, ...v });
          state.rentals.push(r);
          commit();
          bridgeRun(r);
          toast(`${car.name}: ${v.minutes} minutos. ¡Empezó el tiempo!`);
        });
      },
    });
  }

  // ----- Agregar / editar carro
  function openCarModal(car, { added = [] } = {}) {
    const editing = Boolean(car);
    const color = editing ? car.color : C.nextCarColor(state);
    const palette = C.CAR_COLORS.includes(String(color).toLowerCase()) ? C.CAR_COLORS : [color, ...C.CAR_COLORS];
    const busy = editing && activeRentals().some((r) => r.carId === car.id);
    const body = `
      ${added.length ? `<p class="added">Agregados: <strong>${added.map(esc).join(', ')}</strong></p>` : ''}
      <label class="field">Nombre del carro
        <input name="name" value="${editing ? esc(car.name) : ''}" maxlength="${C.CAR_NAME_MAX}" autocomplete="off" placeholder="Ej. Rayo McQueen, Ferrari rojo, Jeep rosado" required>
      </label>
      <fieldset class="swatches">
        <legend>Color</legend>
        ${palette
          .map((c) => `<label style="--sw:${esc(c)}"><input type="radio" name="color" value="${esc(c)}" ${c.toLowerCase() === String(color).toLowerCase() ? 'checked' : ''}><span aria-label="${esc(c)}"></span></label>`)
          .join('')}
      </fieldset>
      <p class="preview" data-role="preview" style="--car:${esc(color)}">${CAR_SVG}<strong></strong></p>
      ${busy ? '<p class="sub">Este carro está en pista: el nombre nuevo se verá en el alquiler actual.</p>' : ''}`;
    const actions = editing
      ? [
          { value: 'cancel', label: 'Cancelar' },
          { value: 'save', label: 'Guardar', kind: 'primary' },
        ]
      : [
          { value: 'another', label: 'Agregar y seguir con otro' },
          { value: 'cancel', label: added.length ? 'Listo' : 'Cancelar' },
          { value: 'add', label: 'Agregar carro', kind: 'primary' },
        ];
    openModal({
      title: editing ? `Editar ${esc(car.name)}` : 'Agregar carro',
      body,
      actions,
      onInput(form) {
        const pv = form.querySelector('[data-role=preview]');
        const picked = form.querySelector('[name=color]:checked');
        pv.style.setProperty('--car', picked ? picked.value : color);
        pv.querySelector('strong').textContent = form.elements.name.value.trim() || 'Nombre del carro';
      },
      onAction(value, form) {
        const name = form.elements.name.value;
        const picked = form.querySelector('[name=color]:checked');
        const chosen = picked ? picked.value : color;
        if (editing) {
          return attempt(() => {
            const before = car.name;
            C.renameCar(state, car.id, name);
            car.color = chosen;
            commit();
            toast(before === car.name ? 'Carro actualizado' : `"${before}" ahora se llama "${car.name}"`);
          });
        }
        let created;
        const ok = attempt(() => {
          created = C.addCar(state, { name, color: chosen });
          commit();
        });
        if (!ok) {
          form.elements.name.focus();
          return false;
        }
        if (value === 'another') setTimeout(() => openCarModal(null, { added: [...added, created.name] }), 0);
        else toast(`${created.name} agregado`);
        return true;
      },
    });
    // En móvil también enfocar el nombre al agregar, para escribir de una vez.
    if (!editing) $('#modalForm [name=name]').focus();
  }

  // ----- Agregar tiempo
  function openExtendModal(r) {
    const s = state.settings;
    const body = `
      <fieldset class="seg chips">
        <legend>Tiempo adicional</legend>
        ${[1, 2, 3]
          .map((b, i) => `<label><input type="radio" name="minutes" value="${b * s.blockMinutes}" ${i === 0 ? 'checked' : ''}><span>+${b * s.blockMinutes} min</span></label>`)
          .join('')}
      </fieldset>
      ${payChoice()}
      <div class="total-box"><span>Valor adicional</span><strong data-role="total"></strong></div>`;
    const read = (form) => ({
      minutes: Number(form.querySelector('[name=minutes]:checked').value),
      ...readPay(form),
    });
    openModal({
      title: esc(r.carName),
      subtitle: 'Agregar más tiempo',
      avatar: carColorOf(r),
      body,
      actions: [
        { value: 'cancel', label: 'Cancelar' },
        { value: 'ok', label: 'Agregar tiempo', kind: 'primary' },
      ],
      onInput(form) {
        const v = read(form);
        form.querySelector('[data-role=total]').textContent = money(C.priceFor(r.kids, v.minutes, s));
      },
      onAction(value, form) {
        const v = read(form);
        return attempt(() => {
          C.extendRental(r, { ...v, settings: s, now: Date.now() });
          resetAlerts(r.id);
          commit();
          bridgeRun(r);
          toast(`+${v.minutes} min para ${r.carName}`);
        });
      },
    });
  }

  // ----- Cobrar
  function openChargeModal(r, { afterFinish = false } = {}) {
    const t = C.rentalTotals(r);
    if (t.balance <= 0) return;
    const body = `
      <div class="total-box"><span>Debe</span><strong>${money(t.balance)}</strong>${t.paid ? `<small>Ya pagó ${money(t.paid)} de ${money(t.charged)}</small>` : ''}</div>
      ${payChoice({ allowLater: false })}`;
    openModal({
      title: esc(r.carName),
      subtitle: afterFinish ? 'Falta cobrar este alquiler' : 'Cobrar',
      avatar: carColorOf(r),
      body,
      actions: [
        { value: 'cancel', label: afterFinish ? 'Queda debiendo' : 'Cancelar' },
        { value: 'pay', label: `Recibí ${money(t.balance)}`, kind: 'primary' },
      ],
      onAction(value, form) {
        const amount = t.balance;
        const { method } = readPay(form);
        return attempt(() => {
          C.addPayment(r, { amount, method, now: Date.now() });
          commit();
          toast(`Pago de ${money(amount)} con ${method} registrado`);
        });
      },
      onClose() {
        if (afterFinish) toast(`${r.carName}: queda pendiente ${money(C.rentalTotals(r).balance)}`, 'warn');
      },
    });
  }

  // ----- Finalizar
  function finishFlow(r) {
    const s = state.settings;
    const now = Date.now();
    const t = C.rentalTotals(r);
    const done = () =>
      attempt(() => {
        // Sin cobro por tiempo extra: se termina con lo que ya se cobró.
        C.finishRental(r, { now: Date.now(), settings: s, overtimeMinutes: 0 });
        resetAlerts(r.id);
        commit();
        bridgeRun(r);
        if (C.rentalTotals(r).balance > 0) setTimeout(() => openChargeModal(r, { afterFinish: true }), 0);
        else toast(`${r.carName} quedó libre`);
      });

    const remaining = C.endAt(r) - now;
    openModal({
      title: esc(r.carName),
      subtitle: 'Terminar alquiler',
      avatar: carColorOf(r),
      body: `<p>${remaining > 0 ? `Aún quedan <strong>${C.formatClock(remaining)}</strong> de tiempo.` : remaining < -60000 ? `Se pasó <strong>${Math.floor(-remaining / 60000)} min</strong> del tiempo (no se cobra extra).` : 'El tiempo terminó.'}</p>
        <div class="total-box"><span>Total del alquiler</span><strong>${money(t.charged)}</strong><small>${t.balance > 0 ? `Pendiente por cobrar ${money(t.balance)}` : 'Pagado'}</small></div>`,
      actions: [
        { value: 'cancel', label: 'Volver' },
        { value: 'finish', label: 'Terminar', kind: 'primary' },
      ],
      onAction() {
        return done();
      },
    });
  }

  // ----- Detalle
  function openDetailModal(r) {
    const t = C.rentalTotals(r);
    const moves = [
      ...r.charges.map((c) => ({ at: c.at, text: `${C.CHARGE_LABELS[c.type]} · ${c.minutes} min`, amount: c.amount })),
      ...r.payments.map((p) => ({ at: p.at, text: `Pago · ${esc(p.method)}`, amount: -p.amount })),
      ...(r.writeOff ? [{ at: r.writeOff.at, text: `No pagó${r.writeOff.reason ? ' · ' + esc(r.writeOff.reason) : ''}`, amount: -r.writeOff.amount }] : []),
    ].sort((a, b) => a.at - b.at);
    const canWriteOff = r.status === 'finished' && t.balance > 0;
    const actions = [{ value: 'cancel', label: 'Cerrar' }];
    if (r.status !== 'cancelled') actions.push({ value: 'void', label: 'Anular alquiler', kind: 'danger' });
    if (canWriteOff) actions.push({ value: 'writeoff', label: 'Marcar "no pagó"', kind: 'warn' });
    if (r.status !== 'cancelled' && t.balance > 0) actions.push({ value: 'pay', label: 'Cobrar', kind: 'primary' });

    openModal({
      title: `${esc(r.carName)} · ALQ-${C.shortRef(r.id)}`,
      body: `
        <dl class="detail">
          <div><dt>Estado</dt><dd>${C.STATUS_LABELS[r.status]}</dd></div>
          <div><dt>Pago</dt><dd>${r.status === 'cancelled' ? '—' : C.PAY_STATUS_LABELS[t.payStatus]}</dd></div>
          <div><dt>Niños</dt><dd>${r.kids}</dd></div>
          <div><dt>Tiempo</dt><dd>${r.minutes} min</dd></div>
          <div><dt>Inicio</dt><dd>${C.dayKey(r.startAt)} ${C.formatTime(r.startAt)}</dd></div>
          <div><dt>Fin</dt><dd>${r.finishedAt ? C.formatTime(r.finishedAt) : '—'}</dd></div>
          <div><dt>Cliente</dt><dd>${esc(r.customer) || '—'}</dd></div>
          <div><dt>Saldo</dt><dd>${money(Math.max(0, t.balance))}</dd></div>
        </dl>
        <h3>Movimientos</h3>
        <table class="table compact"><tbody>
          ${moves.map((m) => `<tr><td>${C.formatTime(m.at)}</td><td>${m.text}</td><td class="num">${money(m.amount)}</td></tr>`).join('')}
        </tbody></table>
        ${canWriteOff ? '<label class="field">Motivo si no pagó (opcional)<input name="reason" maxlength="80"></label>' : ''}`,
      actions,
      onAction(value, form) {
        if (value === 'pay') {
          setTimeout(() => openChargeModal(r), 0);
          return true;
        }
        if (value === 'writeoff') {
          if (!confirm(`¿Registrar que no pagó ${money(t.balance)}? Se contabiliza como pérdida.`)) return false;
          return attempt(() => {
            C.writeOffRental(r, { now: Date.now(), reason: form.elements.reason ? form.elements.reason.value : '' });
            commit();
            toast('Registrado como no pagado', 'warn');
          });
        }
        if (value === 'void') {
          if (!confirm('¿Anular este alquiler? Dejará de contar en ventas y pagos (úsalo para errores o devoluciones).')) return false;
          const wasActive = r.status === 'active';
          return attempt(() => {
            C.cancelRental(r, Date.now());
            commit();
            if (wasActive) bridgeRun(r);
            toast('Alquiler anulado', 'warn');
          });
        }
        return true;
      },
    });
  }

  // ----- Gasto
  function openExpenseModal() {
    const day = ui.from === ui.to ? ui.from : today();
    openModal({
      title: 'Registrar gasto',
      body: `
        <label class="field">Concepto<input name="concept" maxlength="80" required placeholder="Ej. carga de baterías, almuerzo, repuesto"></label>
        <label class="field">Categoría<select name="category">${C.EXPENSE_CATEGORIES.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
        <label class="field">Valor<input name="amount" inputmode="numeric" required placeholder="0"></label>
        <label class="field">Pagado con<select name="method">${PAY_METHODS.map((m) => `<option>${esc(m)}</option>`).join('')}</select></label>
        <label class="field">Fecha<input type="date" name="day" value="${day}" max="${today()}"></label>`,
      actions: [
        { value: 'cancel', label: 'Cancelar' },
        { value: 'save', label: 'Guardar gasto', kind: 'primary' },
      ],
      onAction(value, form) {
        const f = form.elements;
        return attempt(() => {
          const e = C.createExpense({
            concept: f.concept.value,
            category: f.category.value,
            amount: C.parseMoney(f.amount.value),
            method: f.method.value,
            day: f.day.value || today(),
            now: Date.now(),
          });
          state.expenses.push(e);
          commit();
          toast(`Gasto de ${money(e.amount)} registrado`);
        });
      },
    });
  }

  // ---------------------------------------------------------------- acciones
  function setRange(kind) {
    const t = today();
    if (kind === 'today') ui.from = ui.to = t;
    else if (kind === 'yesterday') ui.from = ui.to = shiftDay(t, -1);
    else if (kind === 'week') {
      ui.from = shiftDay(t, -6);
      ui.to = t;
    } else if (kind === 'month') {
      ui.from = `${t.slice(0, 8)}01`;
      ui.to = t;
    }
  }

  function readCashForm() {
    const box = $('[data-cash]');
    const opening = C.parseMoney(box.querySelector('[name=openingCash]').value);
    const countedRaw = box.querySelector('[name=countedCash]').value.trim();
    return { opening, counted: countedRaw === '' ? null : C.parseMoney(countedRaw), notes: box.querySelector('[name=notes]').value };
  }

  const actions = {
    go: (d) => {
      ui.view = d.view;
      render();
    },
    rent: (d) => {
      const car = state.cars.find((c) => c.id === d.car);
      if (car) openRentModal(car, Number(d.kids) || 1);
    },
    'goto-alert': () => {
      if (ui.view !== 'pista') {
        ui.view = 'pista';
        render();
      }
      const first = $('.car-card.expired, .car-card.warn');
      if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    'text-size': () => {
      const order = Object.keys(C.TEXT_SIZES);
      const i = order.indexOf(state.settings.textSize);
      state.settings.textSize = order[(i + 1) % order.length];
      commit();
      toast(`Letra: ${state.settings.textSize.replace('-', ' ')}`);
    },
    extend: (d) => {
      const r = findRental(d.id);
      if (r) openExtendModal(r);
    },
    charge: (d) => {
      const r = findRental(d.id);
      if (r) openChargeModal(r);
    },
    finish: (d) => {
      const r = findRental(d.id);
      if (r) finishFlow(r);
    },
    silence: (d) => {
      ui.silenced.add(d.id);
      tick();
    },
    detail: (d) => {
      const r = findRental(d.id);
      if (r) openDetailModal(r);
    },
    'reg-shift': (d) => {
      ui.regDay = shiftDay(ui.regDay, Number(d.delta));
      render();
    },
    'export-rentals': () => {
      download(`alquileres-${ui.regDay}.csv`, C.rentalsCSV(state, ui.regDay, ui.regDay), 'text/csv;charset=utf-8');
    },
    range: (d) => {
      setRange(d.range);
      render();
    },
    'add-expense': () => openExpenseModal(),
    'delete-expense': (d) => {
      const e = state.expenses.find((x) => x.id === d.id);
      if (!e || !confirm(`¿Eliminar el gasto "${e.concept}" por ${money(e.amount)}?`)) return;
      state.expenses = state.expenses.filter((x) => x.id !== d.id);
      commit();
    },
    'export-journal': () => {
      const name = ui.from === ui.to ? ui.from : `${ui.from}_a_${ui.to}`;
      download(`libro-diario-${name}.csv`, C.journalCSV(C.journal(state, ui.from, ui.to)), 'text/csv;charset=utf-8');
    },
    print: () => window.print(),
    'save-closure': () => {
      const v = readCashForm();
      state.closures[ui.from] = {
        openingCash: v.opening,
        countedCash: v.counted,
        notes: v.notes.trim(),
        closedAt: v.counted === null ? null : Date.now(),
      };
      commit();
      toast(v.counted === null ? 'Base de caja guardada' : 'Cierre de caja guardado');
    },
    'car-new': () => openCarModal(null),
    'car-edit': (d) => {
      const car = state.cars.find((c) => c.id === d.id);
      if (car) openCarModal(car);
    },
    'car-toggle': (d) => {
      const car = state.cars.find((c) => c.id === d.id);
      if (!car) return;
      car.active = !car.active;
      commit();
    },
    'car-delete': (d) => {
      const car = state.cars.find((c) => c.id === d.id);
      if (!car) return;
      const used = state.rentals.some((r) => r.carId === car.id);
      if (used) {
        if (!confirm(`${car.name} tiene alquileres registrados. Se desactivará para conservar el historial. ¿Continuar?`)) return;
        car.active = false;
      } else {
        if (!confirm(`¿Eliminar ${car.name}?`)) return;
        state.cars = state.cars.filter((c) => c.id !== car.id);
      }
      commit();
    },
    'save-settings': () => {
      const f = $('#settingsForm').elements;
      attempt(() => {
        const blockMinutes = Number(f.blockMinutes.value);
        const minMinutes = Number(f.minMinutes.value);
        const p1 = C.parseMoney(f.price1.value);
        const p2 = C.parseMoney(f.price2.value);
        if (!(blockMinutes >= 1)) throw new Error('Los minutos por bloque deben ser 1 o más');
        if (!(minMinutes >= blockMinutes) || minMinutes % blockMinutes !== 0) {
          throw new Error('El tiempo mínimo debe ser múltiplo de los minutos por bloque');
        }
        if (!(p1 > 0) || !(p2 > 0)) throw new Error('Los precios deben ser mayores que cero');
        const durationOptions = f.durationOptions.value
          .split(/[,\s]+/)
          .map(Number)
          .filter((m) => m >= minMinutes && m % blockMinutes === 0);
        const uniqueOptions = [...new Set(durationOptions)].sort((a, b) => a - b);
        state.settings = Object.assign({}, state.settings, {
          businessName: f.businessName.value.trim() || 'Carritos Kids',
          prices: { 1: p1, 2: p2 },
          blockMinutes,
          minMinutes,
          durationOptions: uniqueOptions.length ? uniqueOptions : [minMinutes],
          warnSeconds: Math.round(Math.max(0, Number(String(f.warnMinutes.value).replace(',', '.')) || 0) * 60),
          sound: f.sound.checked,
          voice: f.voice.checked,
          textSize: f.textSize.value in C.TEXT_SIZES ? f.textSize.value : 'grande',
        });
        commit();
        toast('Ajustes guardados');
      });
    },
    'update-app': () => updateApp(),
    'bridge-connect': () => bridgeConnect(),
    'bridge-disconnect': () => {
      B.disconnect();
      render();
    },
    'bridge-learn': (d) => {
      const car = state.cars.find((c) => c.id === d.car);
      if (!car || !car.remoteSlot) return;
      if (!bridgeReady()) return toast('Primero conecte el puente', 'warn');
      openLearnModal(car);
    },
    'bridge-press': (d) => {
      const car = state.cars.find((c) => c.id === d.car);
      if (!car || !car.remoteSlot) return;
      if (!bridgeReady()) return toast('Primero conecte el puente', 'warn');
      if (!confirm(`¿Oprimir el botón de ${car.name}?\nSi está apagado se enciende; si está andando se apaga.`)) return;
      B.send(`PRESS ${car.remoteSlot}`).then(
        () => toast(`Botón de ${car.name} oprimido`),
        () => toast('No se pudo enviar al puente', 'warn')
      );
    },
    'enable-notify': () => enableNotifications(),
    'notify-dismiss': () => {
      try {
        localStorage.setItem(NOTIFY_DISMISS_KEY, '1');
      } catch (_) {
        /* sin almacenamiento: se vuelve a mostrar */
      }
      toast('Puede activarlas cuando quiera en Ajustes');
      render();
    },
    'notify-howto': () => {
      ui.view = 'ajustes';
      render();
      const el = $('#notify-panel');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    'test-notify': () => showNotification('🔔 Prueba', 'Así le llegan los avisos de tiempo.', 'prueba'),
    'test-sound': () => {
      unlockAudio();
      unlockSpeech();
      setTimeout(beep, 50);
      setTimeout(() => speak('Así se escucha el aviso. Se acabó el tiempo de Rayo McQueen', { force: true }), 900);
      if (navigator.vibrate) navigator.vibrate(200);
      askNotificationPermission();
    },
    backup: () => {
      download(`respaldo-carritos-${today()}.json`, S.exportBackup(state), 'application/json');
      state.settings.lastBackupAt = Date.now();
      commit();
      toast('Copia descargada. Guárdela en un lugar seguro (por ejemplo, envíela por WhatsApp o correo).');
    },
    wipe: () => {
      if (!confirm('¿Borrar TODOS los datos (alquileres, gastos, cierres y carros)? Esta acción no se puede deshacer.')) return;
      if (prompt('Para confirmar escribe BORRAR') !== 'BORRAR') return;
      state = C.defaultState();
      commit();
      toast('Datos borrados', 'warn');
    },
  };

  const changes = {
    regDay: (el) => {
      if (!el.value) return;
      ui.regDay = el.value;
      render();
    },
    from: (el) => {
      if (!el.value) return;
      ui.from = el.value;
      if (ui.to < ui.from) ui.to = ui.from;
      render();
    },
    to: (el) => {
      if (!el.value) return;
      ui.to = el.value;
      if (ui.from > ui.to) ui.from = ui.to;
      render();
    },
    'car-name': (el) => {
      const car = state.cars.find((c) => c.id === el.dataset.id);
      if (!car) return;
      const before = car.name;
      const ok = attempt(() => C.renameCar(state, car.id, el.value));
      if (!ok) {
        el.value = before;
        return;
      }
      commit();
      if (before !== car.name) toast(`"${before}" ahora se llama "${car.name}"`);
    },
    'bridge-enabled': (el) => {
      state.settings = Object.assign({}, state.settings, { bridgeEnabled: el.checked });
      commit();
      if (!el.checked && B) B.disconnect();
    },
    'car-slot': (el) => {
      const car = state.cars.find((c) => c.id === el.dataset.id);
      if (!car) return;
      const b = Number(el.value) || null;
      if (b && activeRentals().some((r) => r.carId === car.id)) toast('Ojo: este carro está en pista; el cambio aplica desde el próximo alquiler', 'warn');
      const other = b && state.cars.find((c) => c.id !== car.id && Number(c.remoteSlot) === b);
      if (other) {
        other.remoteSlot = null;
        toast(`${slotLabel(b)} ya no es de ${other.name}`, 'warn');
      }
      car.remoteSlot = b;
      commit();
    },
    'bridge-cycle': (el) => {
      const v = Number(el.value);
      if (!(v >= 1)) return toast('Escriba los minutos del cronómetro del carro', 'warn');
      state.settings = Object.assign({}, state.settings, { bridgeCycleMinutes: v });
      commit();
      if (bridgeReady()) B.send(`CFG ${Math.round(v * 60)} ${Math.round(state.settings.bridgeMarginSeconds)}`).catch(() => {});
    },
    'bridge-margin': (el) => {
      const v = Number(el.value);
      if (!(v >= 0)) return;
      state.settings = Object.assign({}, state.settings, { bridgeMarginSeconds: v });
      commit();
      if (bridgeReady()) B.send(`CFG ${Math.round(state.settings.bridgeCycleMinutes * 60)} ${Math.round(v)}`).catch(() => {});
    },
    'car-color': (el) => {
      const car = state.cars.find((c) => c.id === el.dataset.id);
      if (!car) return;
      car.color = el.value;
      commit();
    },
    restore: (el) => {
      const file = el.files && el.files[0];
      if (!file) return;
      file.text().then((text) => {
        attempt(() => {
          const next = S.parseBackup(text);
          if (!confirm(`¿Reemplazar los datos actuales con el respaldo (${next.rentals.length} alquileres)?`)) return;
          state = next;
          commit();
          toast('Respaldo restaurado');
        });
        el.value = '';
      });
    },
  };

  const inputs = {
    cash: () => {
      const v = readCashForm();
      const cs = C.cashSummary(state, ui.from);
      const expected = v.opening + cs.cashIn - cs.cashOut;
      $('[data-role=expected]').textContent = money(expected);
      $('[data-role=diff]').textContent = v.counted === null ? '—' : diffLabel(v.counted - expected);
    },
  };

  // ---------------------------------------------------------------- eventos
  document.addEventListener('click', (e) => {
    const tab = e.target.closest('nav [data-view]');
    if (tab) {
      ui.view = tab.dataset.view;
      render();
      $('#main').focus({ preventScroll: true });
      return;
    }
    const btn = e.target.closest('[data-action]');
    if (btn && actions[btn.dataset.action]) actions[btn.dataset.action](btn.dataset, btn, e);
  });
  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-change]');
    if (el && changes[el.dataset.change]) changes[el.dataset.change](el);
  });
  document.addEventListener('input', (e) => {
    const el = e.target.closest('[data-input]');
    if (el && inputs[el.dataset.input]) inputs[el.dataset.input](el);
  });
  const submits = {
    'car-add': (form) => {
      const name = form.elements.name;
      const ok = attempt(() => {
        const car = C.addCar(state, { name: name.value, color: form.elements.color.value });
        commit();
        toast(`${car.name} agregado`);
      });
      const input = $('form[data-submit=car-add] [name=name]');
      if (input) input.focus();
      if (!ok) name.focus();
    },
  };
  document.addEventListener('submit', (e) => {
    const form = e.target.closest('form[data-submit]');
    if (!form) return;
    e.preventDefault();
    if (submits[form.dataset.submit]) submits[form.dataset.submit](form);
  });
  document.addEventListener(
    'pointerdown',
    () => {
      unlockAudio();
      unlockSpeech();
    },
    { passive: true }
  );
  // Pedir al navegador que no borre los datos de la app para liberar espacio.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      wakeLock = null;
      tick();
    }
  });
  // Si los datos cambian en otra pestaña, recargar.
  window.addEventListener('storage', (e) => {
    if (e.key === S.KEY) {
      state = S.load();
      if (!$('#modal').open) render();
    }
  });

  // Al cambiar de día, las fechas "hoy" se actualizan solas.
  let lastDay = today();
  setInterval(() => {
    const d = today();
    if (d !== lastDay) {
      if (ui.regDay === lastDay) ui.regDay = d;
      if (ui.from === lastDay && ui.to === lastDay) ui.from = ui.to = d;
      lastDay = d;
      if (!$('#modal').open) render();
    }
    tick();
  }, 1000);

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker
      .register('sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        // Buscar versión nueva cada vez que se vuelve a la app y cada 30 minutos.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
        setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
      })
      .catch(() => {});
    // Cuando llega una versión nueva, recargar (sin interrumpir una ventana abierta).
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      const dlg = $('#modal');
      if (dlg.open) dlg.addEventListener('close', () => location.reload(), { once: true });
      else location.reload();
    });
  }

  render();
})();
