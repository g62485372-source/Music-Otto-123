/* Мост между интерфейсом плеера (тот же, что на ПК) и приложением на телефоне.

   Подключается перед app.js. Всё, чего нет на телефоне (окна, трей, обновления, Telegram на ПК,
   скачивание в папку ПК), здесь намеренно не определено: модули интерфейса сами прячут такие пункты. */

  // Звук без хрипов в фоне: большие буферы и, пока приложение свёрнуто, обход эквалайзера и анализатора (если эквалайзер ровный).
  (function () {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const rec = { ctx: null, src: null, biq: [] };
    const Wrapped = function (opts) { const c = new AC(Object.assign({ latencyHint: 'playback' }, opts || {})); rec.ctx = c; return c; };
    Wrapped.prototype = AC.prototype;
    window.AudioContext = Wrapped;
    const pm = AC.prototype;
    const mes = pm.createMediaElementSource;
    pm.createMediaElementSource = function (el) { const n = mes.call(this, el); rec.src = n; return n; };
    const cb = pm.createBiquadFilter;
    pm.createBiquadFilter = function () { const n = cb.call(this); rec.biq.push(n); return n; };
    let bypassed = false;
    window.__bg = (hidden) => {
      try {
        if (!rec.src || !rec.ctx || !rec.biq.length) return;
        if (hidden && !bypassed) {
          if (rec.biq.some(b => Math.abs(b.gain.value) > 0.05)) return; // эквалайзер включён — не трогаем
          rec.src.disconnect(); rec.src.connect(rec.ctx.destination); bypassed = true;
        } else if (!hidden && bypassed) {
          rec.src.disconnect(); rec.src.connect(rec.biq[0]); bypassed = false;
        }
      } catch (e) { /* оставляем как есть */ }
    };
  })();


  // Звук через настоящий плеер Android (ExoPlayer): элемент <audio> остаётся только «пультом» для app.js.
  (function () {
    const N = window.OttoNative;
    const a = document.getElementById('audio');
    if (!N || !N.aSet || !a) return;
    // «Web Audio» подменён пультом: эквалайзер и спектр считает сам телефон (DspProcessor), страница только рисует.
    const prm = (v) => ({ value: v });
    const mkNode = () => ({ connect(n) { return n; }, disconnect() {}, gain: prm(0), frequency: prm(0), Q: prm(1), detune: prm(0), type: '' });
    const specCache = new Uint8Array(1024), smoothed = new Float32Array(1024);
    let lastSpec = 0;
    const pullSpec = () => {
      const now = performance.now();
      if (now - lastSpec < 28) return;
      lastSpec = now;
      try { const b = atob(N.aSpec()); for (let i = 0; i < 1024 && i < b.length; i++) specCache[i] = b.charCodeAt(i); } catch (e) {}
    };
    const Fake = function () { this.state = 'running'; this.destination = {}; this.sampleRate = 44100; this.currentTime = 0; };
    Fake.prototype.resume = function () { return Promise.resolve(); };
    Fake.prototype.suspend = function () { return Promise.resolve(); };
    Fake.prototype.close = function () { return Promise.resolve(); };
    Fake.prototype.createMediaElementSource = function () { return mkNode(); };
    Fake.prototype.createBiquadFilter = function () { return mkNode(); };
    Fake.prototype.createGain = function () { return mkNode(); };
    Fake.prototype.createAnalyser = function () {
      const an = mkNode();
      an.fftSize = 2048; an.frequencyBinCount = 1024; an.smoothingTimeConstant = 0.8;
      an.getByteFrequencyData = function (arr) {
        pullSpec();
        const k = Math.min(0.97, Math.max(0, an.smoothingTimeConstant));
        for (let i = 0; i < arr.length && i < 1024; i++) { smoothed[i] = smoothed[i] * k + specCache[i] * (1 - k); arr[i] = smoothed[i]; }
      };
      an.getByteTimeDomainData = function (arr) { arr.fill(128); };
      return an;
    };
    window.AudioContext = Fake; window.webkitAudioContext = Fake;
    let src = '', paused = true, ended = false, ct = 0, du = NaN, vol = 1, rate = 1, keep = true, err = null;
    let metaSent = false, lastCmd = 0, errSent = false, lastDur = 0, endedSent = false;
    const fire = (n) => { try { a.dispatchEvent(new Event(n)); } catch (e) {} };
    const def = (k, g, s) => Object.defineProperty(a, k, { configurable: true, get: g, set: s });
    def('src', () => src, (v) => {
      src = String(v || ''); ended = false; endedSent = false; ct = 0; du = NaN; err = null; errSent = false; metaSent = false; lastDur = 0; paused = true;
      if (src) { N.aSet(new URL(src, location.href).href); } else { N.aStop(); }
    });
    a.getAttribute = function (n) { return n === 'src' ? (src || null) : Element.prototype.getAttribute.call(a, n); };
    a.removeAttribute = function (n) { if (n === 'src') { src = ''; paused = true; N.aStop(); } else Element.prototype.removeAttribute.call(a, n); };
    a.load = function () { if (!src) N.aStop(); };
    a.play = function () {
      if (!src) return Promise.reject(new Error('no src'));
      lastCmd = Date.now(); paused = false; ended = false; endedSent = false; N.aPlay();
      try { window.applyEq && window.applyEq(); } catch (e) {}
      fire('play'); return Promise.resolve();
    };
    a.pause = function () { lastCmd = Date.now(); if (!paused) { paused = true; N.aPause(); fire('pause'); } else N.aPause(); };
    def('paused', () => paused, () => {});
    def('ended', () => ended, () => {});
    def('currentTime', () => ct, (v) => { ct = Number(v) || 0; N.aSeek(ct * 1000); });
    def('duration', () => du, () => {});
    def('volume', () => vol, (v) => { vol = Math.max(0, Math.min(1, Number(v))); N.aVol(vol); });
    const setRate = () => N.aRate(rate, keep);
    def('playbackRate', () => rate, (v) => { rate = Number(v) || 1; setRate(); });
    def('defaultPlaybackRate', () => rate, (v) => { rate = Number(v) || 1; setRate(); });
    def('preservesPitch', () => keep, (v) => { keep = !!v; setRate(); });
    def('readyState', () => (isFinite(du) ? 4 : 0), () => {});
    def('error', () => err, () => {});
    window.__eqHook = (l, m, h, k, lim) => { try { N.aEq(l, m, h, k || 1, lim !== false); } catch (e) {} };
    function poll() {
      let s;
      try { s = String(N.aState()).split('|'); } catch (e) { return; }
      if (!src || s.length < 6) return;
      const pos = Number(s[0]) / 1000, dur = Number(s[1]) / 1000, pwr = s[2] === '1', end = s[4] === '1', er = s[5];
      if (er && !errSent) { errSent = true; err = { code: 4, message: er }; paused = true; fire('error'); return; }
      if (dur > 0 && dur !== lastDur) { lastDur = dur; du = dur; if (!metaSent) { metaSent = true; fire('loadedmetadata'); } fire('durationchange'); }
      // пауза/воспроизведение по инициативе системы (звонок, наушники, другое приложение)
      if (Date.now() - lastCmd > 800 && !end && pwr === paused) { paused = !pwr; fire(paused ? 'pause' : 'play'); }
      if (end) {
        if (!endedSent) { endedSent = true; ended = true; ct = isFinite(du) ? du : pos; paused = true; fire('timeupdate'); fire('ended'); }
        return;
      }
      ct = pos; fire('timeupdate');
    }
    window.__aPoll = poll;
    setInterval(poll, 500);
  })();

(function () {
  'use strict';
  document.documentElement.classList.add('android');
  document.body.classList.add('android');

  // Свой адрес и код: плеер открыт на самом телефоне, подключаемся без ввода.
  try {
    const x = new XMLHttpRequest();
    x.open('GET', '/app/api/self', false);
    x.send();
    const me = JSON.parse(x.responseText);
    localStorage.setItem('host', JSON.stringify(me.host));
    localStorage.setItem('key', JSON.stringify(me.key));
    localStorage.setItem('auto', 'true');
    localStorage.setItem('phoneName', JSON.stringify(me.name || 'Телефон'));
  } catch (e) { /* откроется экран подключения */ }

  // Выбор файла на телефоне: нативное окно выбора, ответ приходит в window.__picked.
  const waits = {};
  let pickN = 0;
  window.__picked = (id, r) => { const f = waits[id]; delete waits[id]; if (f) f(r); };
  function pick(kind, mimes) {
    return new Promise((res) => {
      const N = window.OttoNative;
      if (!N || !N.pick) { res({ error: 'Выбор файла недоступен' }); return; }
      const id = ++pickN;
      waits[id] = res;
      try { N.pick(id, kind, mimes); } catch (e) { delete waits[id]; res({ error: 'Не открылся выбор файла' }); }
    });
  }

  const post = (u, body) => fetch(u, { method: 'POST', body: JSON.stringify(body) });

  window.otto = {
    onPhoneUp() {}, onPhoneDown() {}, onProgress() {}, onKeyAction() {},
    loadLibrary: async () => {
      try {
        const r = await fetch('/app/api/lib', { cache: 'no-store' });
        return { dir: 'Телефон', data: r.ok ? await r.json() : null };
      } catch (e) { return { dir: 'Телефон', data: null }; }
    },
    saveLibrary: async (d) => { try { await post('/app/api/lib', d); } catch (e) { /* повторим при следующем изменении */ } return { ok: true }; },
    exists: async () => false,
    removeFiles: async (list) => {
      for (const p of (list || [])) {
        const m = /^\/app\/media\/([A-Za-z0-9._-]+)$/.exec(String(p || ''));
        if (m) { try { await fetch('/app/api/rm?name=' + m[1]); } catch (e) { /* ничего */ } }
      }
      return { ok: true };
    },
    chooseBackground: () => pick('bg', 'image/*,video/*'),
    chooseImage: (kind) => pick(kind === 'cover' ? 'cover' : 'skin', 'image/*'),
    getLyrics: async (q) => {
      try {
        const u = '/app/api/lyrics?' + new URLSearchParams({ title: q.title || '', artist: q.artist || '', duration: String(q.duration || 0) });
        return await (await fetch(u)).json();
      } catch (e) { return { error: 'Нет связи с сервисом текстов' }; }
    },
    localUrl: (f) => f,
    setZoom: (f) => { document.documentElement.style.setProperty('--ui-zoom', String(f)); document.body.style.zoom = f === 1 ? '' : String(f); },
  };

  // ---------- связь с оболочкой приложения: шторка, экран блокировки, кнопки наушников ----------
  const N = window.OttoNative;
  const au = document.getElementById('audio');
  const $ = (s) => document.querySelector(s);
  let lastSent = '';
  function push() {
    if (!N || !au) return;
    const title = ($('#sideTitle') || {}).textContent || '';
    if (!title || title === 'Music Otto') return;
    const cov = $('#sideCover');
    const art = cov && cov.getAttribute('src') && /^http:\/\/127\.0\.0\.1/.test(cov.src) ? cov.src : '';
    const msg = JSON.stringify({
      title, artist: ($('#sideArtist') || {}).textContent || '', playing: !au.paused && !au.ended,
      pos: Math.round((au.currentTime || 0) * 1000), dur: Math.round((isFinite(au.duration) ? au.duration : 0) * 1000), art,
    });
    if (msg === lastSent) return;
    lastSent = msg;
    try { N.now(msg); } catch (e) { /* ignore */ }
  }
  if (au) for (const ev of ['play', 'pause', 'loadedmetadata', 'seeked', 'ended', 'emptied']) au.addEventListener(ev, () => setTimeout(push, 60));
  const tEl = $('#sideTitle');
  if (tEl) new MutationObserver(() => setTimeout(push, 120)).observe(tEl, { childList: true, characterData: true, subtree: true });
  setInterval(() => { lastSent = ''; if (au && !au.paused) push(); }, 15000);

  window.__nativeCmd = (c, v) => {
    if (c === 'toggle') $('#playBtn').click();
    else if (c === 'play') { if (au.paused) $('#playBtn').click(); }
    else if (c === 'pause') { if (!au.paused) $('#playBtn').click(); }
    else if (c === 'next') $('#nextBtn').click();
    else if (c === 'prev') $('#prevBtn').click();
    else if (c === 'seek') { au.currentTime = (v || 0) / 1000; }
  };


  // Настройки: прячем настольные группы, добавляем «Обновить список».
  const HIDE = ['Telegram', 'Режим окна', 'Окно и поведение', 'Горячие клавиши', 'Обновления'];
  function tidySettings() {
    const st = $('#settings'); if (!st) return;
    st.querySelectorAll('.set-label').forEach(l => {
      const t = (l.textContent || '');
      if (/трей|Крестик/i.test(t)) { const r = l.closest('.set-row, .row, label, div'); if (r) r.style.display = 'none'; }
    });
    st.querySelectorAll('.set-label, summary, h3').forEach(h => {
      const t = h.textContent || '';
      if (HIDE.some(x => t.indexOf(x) >= 0)) { const g = h.closest('.set-group, details, section'); if (g) g.style.display = 'none'; }
    });
    pbgGroup();
    scGroup();
    if (!$('#phoneRefresh') && $('#refreshBtn')) {
      const b = document.createElement('button');
      b.id = 'phoneRefresh'; b.className = 'btn'; b.textContent = 'Обновить список песен';
      b.style.cssText = 'margin:10px 0;width:100%;padding:12px;border-radius:12px;background:#1a1a1a;color:#fff;border:1px solid #333;font-size:15px';
      b.onclick = () => $('#refreshBtn').click();
      const head = st.querySelector('.set-head');
      if (head) head.insertAdjacentElement('afterend', b); else st.prepend(b);
    }
  }

  // Подгонка своего фона под экран телефона.
  const PBG_KEY = 'phoneBg';
  let pbg = { fit: 'cover', x: 50, y: 50 };
  try { Object.assign(pbg, JSON.parse(localStorage.getItem(PBG_KEY) || '{}')); } catch (e) { /* по умолчанию */ }
  function pbgApply() {
    const r = document.documentElement.style;
    r.setProperty('--pbg-fit', pbg.fit);
    r.setProperty('--pbg-x', pbg.x + '%');
    r.setProperty('--pbg-y', pbg.y + '%');
    try { localStorage.setItem(PBG_KEY, JSON.stringify(pbg)); } catch (e) { /* ничего */ }
  }
  pbgApply();
  function pbgGroup() {
    if ($('#pbgGroup')) return;
    const st = $('#settings'); if (!st) return;
    const g = document.createElement('div');
    g.className = 'set-group'; g.id = 'pbgGroup';
    g.innerHTML = '<div class="set-label">Фон: как вписать в экран</div>' +
      '<div class="pbg-seg"><button data-f="cover">Заполнить</button><button data-f="contain">Целиком</button><button data-f="fill">Растянуть</button></div>' +
      '<div class="set-sub"><span>Сдвиг влево–вправо</span><input type="range" id="pbgX" min="0" max="100" aria-label="Сдвиг фона по горизонтали"></div>' +
      '<div class="set-sub"><span>Сдвиг вверх–вниз</span><input type="range" id="pbgY" min="0" max="100" aria-label="Сдвиг фона по вертикали"></div>';
    const mark = () => g.querySelectorAll('.pbg-seg button').forEach(b => b.classList.toggle('on', b.dataset.f === pbg.fit));
    g.querySelectorAll('.pbg-seg button').forEach(b => b.onclick = () => { pbg.fit = b.dataset.f; mark(); pbgApply(); });
    const x = g.querySelector('#pbgX'), y = g.querySelector('#pbgY');
    x.value = pbg.x; y.value = pbg.y;
    x.oninput = () => { pbg.x = +x.value; pbgApply(); };
    y.oninput = () => { pbg.y = +y.value; pbgApply(); };
    mark();
    let anchor = null;
    st.querySelectorAll('.set-label').forEach(l => { if (!anchor && /^Тема/.test((l.textContent || '').trim())) anchor = l.closest('.set-group'); });
    if (anchor) anchor.insertAdjacentElement('afterend', g);
    else (st.querySelector('#setScroll') || st).prepend(g);
  }

  // Скачивание из SoundCloud по ссылке.
  window.__scStatus = (t, done) => {
    const el = $('#scStatus'); if (el) el.textContent = t;
    const b = $('#scGo'); if (b) b.disabled = !done && !!b.dataset.busy;
    if (done) { if (b) { b.disabled = false; delete b.dataset.busy; } if (!/^Не получилось|^Вставь/.test(t)) { const r = $('#refreshBtn'); if (r) setTimeout(() => r.click(), 1500); } }
  };
  function scGroup() {
    if ($('#scGroup')) return;
    const st = $('#settings'); if (!st) return;
    const g = document.createElement('div');
    g.className = 'set-group'; g.id = 'scGroup';
    g.innerHTML = '<div class="set-label">Скачать из SoundCloud</div>' +
      '<input id="scUrl" type="url" placeholder="Вставь ссылку на песню или плейлист" style="width:100%;padding:12px;border-radius:12px;border:1px solid #333;background:#0a0a0a;color:#fff;font-size:15px;margin:8px 0">' +
      '<button id="scGo" class="btn" style="width:100%;padding:12px;border-radius:12px;background:#1a1a1a;color:#fff;border:1px solid #333;font-size:15px">Скачать</button>' +
      '<div id="scStatus" class="set-sub" style="margin-top:8px"></div>';
    g.querySelector('#scGo').onclick = () => {
      const v = g.querySelector('#scUrl').value.trim();
      const N = window.OttoNative;
      if (!N || !N.scDownload) { g.querySelector('#scStatus').textContent = 'Недоступно'; return; }
      g.querySelector('#scGo').dataset.busy = '1'; g.querySelector('#scGo').disabled = true;
      g.querySelector('#scStatus').textContent = 'Начинаю…';
      N.scDownload(v);
    };
    const anchor = $('#pbgGroup');
    if (anchor) anchor.insertAdjacentElement('afterend', g); else (st.querySelector('#setScroll') || st).prepend(g);
  }
  const stEl = $('#settings');
  if (stEl) { new MutationObserver(() => setTimeout(tidySettings, 50)).observe(stEl, { childList: true, subtree: true }); tidySettings(); }

  // Кнопка «назад»: сначала закрываем открытые панели, и только потом сворачиваем приложение.
  window.__back = () => {
    const st = $('#settings');
    if (st && !st.classList.contains('hidden')) { $('#settingsClose').click(); return true; }
    for (const id of ['#hiddenDlg', '#plDlg', '#statsDlg', '#dupDlg']) {
      const d = $(id);
      if (d && !d.classList.contains('hidden')) { const b = d.querySelector('.x, [id$=Close]'); if (b) { b.click(); return true; } d.classList.add('hidden'); return true; }
    }
    if (document.body.classList.contains('lib-open') && window.innerWidth <= 760) { $('#libBtn').click(); return true; }
    return false;
  };

  // Поиск: крестик и выход (очистить, свернуть).
  (function searchExit() {
    const go = () => {
      const box = document.querySelector('.searchbox'), inp = document.getElementById('search');
      if (!box || !inp) return setTimeout(go, 500);
      if (document.getElementById('searchX')) return;
      const x = document.createElement('button');
      x.id = 'searchX'; x.type = 'button'; x.textContent = '✕'; x.setAttribute('aria-label', 'Закрыть поиск');
      const close = (e) => { if (e) { e.preventDefault(); e.stopPropagation(); } inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.blur(); };
      x.addEventListener('mousedown', (e) => e.preventDefault());
      x.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
      x.addEventListener('click', close);
      x.addEventListener('touchend', close);
      box.appendChild(x);
      inp.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); if (e.key === 'Enter') inp.blur(); });
      // Касание списка убирает клавиатуру, поиск остаётся в тексте
      document.addEventListener('touchstart', (e) => { if (document.activeElement === inp && !e.target.closest('.searchbox')) inp.blur(); }, { passive: true });
    };
    go();
  })();
})();
