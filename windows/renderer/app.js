'use strict';

const $ = (s) => document.querySelector(s);
const audio = $('#audio');
// Нужно, чтобы анализатор спектра получал звук (и с телефона, и из файлов на ПК — оба отдают CORS-заголовки).
audio.crossOrigin = 'anonymous';

const hasOtto = !!(window.otto && window.otto.loadLibrary);

// ---------- состояние ----------
let conn = null;          // { base, key, host, name, badKey } — последний известный телефон
let online = false;       // телефон сейчас отвечает
let quiet = false;        // пользователь нажал на плашку: показываем её в обычном виде
let tracks = [];          // то, что сейчас доступно для показа
let view = [];
let queue = [];
let qi = -1;
let history = [];
let shuffle = false;
let repeat = 'off';       // off | all | one
let seeking = false;
let wantPlay = false;     // хочет ли пользователь, чтобы музыка играла
let playingLocal = false; // текущий трек играет из файла на ПК
let toastTimer = null;

let recovering = false;
let hbTimer = null;
let hbFails = 0;
let retryTimer = null;
let autoRetry = false;

// библиотека на ПК: { autoSync, tracks: { [key]: запись } }
let lib = { autoSync: false, tracks: {}, playlists: {} };
let libDir = '';

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};

// ---------- утилиты ----------
function fmt(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtSize(b) {
  if (b >= 1073741824) return `${(b / 1073741824).toFixed(1)} ГБ`;
  return `${Math.max(1, Math.round(b / 1048576))} МБ`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg, ms = 3000) {
  try { if (cget('toasts') === false) return; } catch { /* настройки ещё не загружены */ }
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

function url(path, extra = '') {
  return `${conn.base}${path}?key=${encodeURIComponent(conn.key)}${extra}`;
}

// Обложка: сохранённая на ПК, иначе с телефона (если он в сети), иначе нет.
function artSrc(t, size) {
  if (t.art && hasOtto) return window.otto.localUrl(t.art);
  if (online && conn && t.onPhone) return url(`/api/tracks/${t.id}/art`, `&size=${size}`);
  return '';
}

async function getJson(u, timeoutMs = 8000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(u, { signal: ctl.signal, cache: 'no-store' });
    if (r.status === 401) throw new Error('bad-key');
    if (!r.ok) throw new Error('http-' + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

function setRange(el, fraction) {
  el.style.setProperty('--p', `${Math.max(0, Math.min(1, fraction)) * 100}%`);
}

// ---------- библиотека: записи и хранение ----------
function trackKey(t) {
  return `${t.size}|${t.duration}|${t.title}|${t.artist}`;
}

let saveTimer = null;
function saveLib(now = false) {
  if (!hasOtto) return;
  clearTimeout(saveTimer);
  const run = () => window.otto.saveLibrary({ v: 1, autoSync: lib.autoSync, tracks: lib.tracks, playlists: lib.playlists || {} });
  if (now) run(); else saveTimer = setTimeout(run, 500);
}

// Добавляем в библиотеку то, что отдал телефон; не трогаем статусы и скачанные файлы.
function mergePhone(list) {
  const seen = new Set();
  const now = Date.now();
  list.forEach((t, i) => {
    const key = trackKey(t);
    seen.add(key);
    let r = lib.tracks[key];
    if (!r) r = lib.tracks[key] = { key, local: null, art: null, status: 'visible', ts: now };
    r.id = t.id; r.title = t.title; r.artist = t.artist; r.album = t.album;
    r.duration = t.duration; r.size = t.size; r.onPhone = true; r.ord = i;
  });
  for (const [k, r] of Object.entries(lib.tracks)) {
    if (seen.has(k)) continue;
    r.onPhone = false;
    r.ord = 1e9;
    if (!r.local && r.status === 'visible') delete lib.tracks[k];
  }
}

function visibleList() {
  return Object.values(lib.tracks)
    .filter((r) => r.status === 'visible' && (r.local || (online && r.onPhone)))
    .sort((a, b) => (a.ord ?? 1e9) - (b.ord ?? 1e9) || String(a.title).localeCompare(String(b.title)));
}

// Можно ли сейчас проиграть трек: есть файл на ПК или телефон в сети.
function canPlay(t) {
  return !!t && t.status === 'visible' && ((!!t.local && hasOtto) || (online && !!conn && !!t.onPhone));
}

// ---------- подключение ----------
function parseHost(input) {
  let h = input.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!h) return null;
  if (!h.includes(':')) h += ':8765';
  return h;
}

function setConnectMsg(text, ok = false) {
  const m = $('#connectMsg');
  m.className = ok ? 'msg ok' : 'msg';
  m.textContent = text;
}

async function connect(hostInput, key, silent = false) {
  const host = parseHost(hostInput);
  if (!host) { setConnectMsg('Введи адрес телефона'); return false; }
  if (!/^\d{6}$/.test(key)) { setConnectMsg('Код — 6 цифр с экрана телефона'); return false; }

  $('#connectBtn').disabled = true;
  setConnectMsg(silent ? 'Жду телефон… подключусь автоматически' : 'Подключаюсь…', true);
  try {
    const base = `http://${host}`;
    const info = await getJson(`${base}/api/info`, 5000);
    if (info.app !== 'music-otto') throw new Error('not-otto');
    const c = { base, key, host, name: info.name || '' };
    conn = c;
    const list = await getJson(url('/api/tracks'), 30000);
    store.set('host', host);
    store.set('key', key);
    store.set('phoneName', c.name);
    store.set('auto', true);
    autoRetry = false;
    clearTimeout(retryTimer);
    online = true;
    quiet = false;
    mergePhone(list);
    saveLib();
    showPlayer();
    return true;
  } catch (e) {
    conn = null;
    online = false;
    if (e.message === 'bad-key') {
      autoRetry = false;
      setConnectMsg('Неверный код');
    } else if (e.message === 'not-otto') {
      autoRetry = false;
      setConnectMsg('По этому адресу не Music Otto');
    } else if (autoRetry) {
      setConnectMsg('Телефон пока недоступен. Жду и пробую снова…', true);
      scheduleRetry();
    } else {
      setConnectMsg('Не удалось подключиться. Проверь, что сервер запущен на телефоне и обе сети совпадают.');
    }
    return false;
  } finally {
    $('#connectBtn').disabled = false;
  }
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    if (!autoRetry || online) return;
    connect($('#host').value, $('#key').value, true);
  }, 4000);
}

function localCount() {
  return Object.values(lib.tracks).filter((r) => r.local && r.status === 'visible').length;
}

function showConnect(msg) {
  stopHeartbeat();
  online = false;
  wantPlay = false;
  playingLocal = false;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  document.body.classList.add('paused');
  $('#player').classList.add('hidden');
  $('#connect').classList.remove('hidden');
  $('#offlineBtn').classList.toggle('hidden', localCount() === 0);
  if (msg) setConnectMsg(msg);
}

function showPlayer() {
  $('#connect').classList.add('hidden');
  $('#player').classList.remove('hidden');
  setConnState();
  applyFilter();
  startHeartbeat();
  updateLibUi();
  if (online) afterOnline();
}

// Вход без телефона: сразу открываем библиотеку, а телефон ищем в фоне.
function enterOffline() {
  const host = store.get('host', '');
  const key = store.get('key', '');
  conn = host && key ? { base: `http://${host}`, key, host, name: store.get('phoneName', '') } : null;
  online = false;
  quiet = false;
  showPlayer();
  if (conn) heartbeat();
}

// ---------- связь: проверка и восстановление ----------
function setConnState() {
  const p = $('#connState');
  const span = p.querySelector('span');
  if (online) {
    p.className = 'pill ok';
    span.textContent = `Подключено${conn && conn.name ? ': ' + conn.name : ''}`;
  } else if (conn && conn.badKey) {
    p.className = 'pill off';
    span.textContent = 'Код на телефоне изменился';
  } else {
    p.className = quiet ? 'pill quiet' : 'pill off';
    span.textContent = quiet ? 'Без телефона' : 'Телефон не в сети';
  }
}

$('#connState').onclick = () => {
  if (online) { toast(`Телефон: ${conn.host}`); return; }
  quiet = true;
  setConnState();
  if (!conn) toast('Телефон не подключён. Нажми «Выйти» и введи адрес.', 4000);
  else if (conn.badKey) toast('Нажми «Выйти» и введи новый код с телефона.', 4000);
  else { toast('Музыка с ПК играет как обычно. Телефон ищу в фоне.'); heartbeat(); }
};

function startHeartbeat() {
  stopHeartbeat();
  hbFails = 0;
  hbTimer = setInterval(heartbeat, 4000);
}

function stopHeartbeat() {
  clearInterval(hbTimer);
  hbTimer = null;
}

async function heartbeat() {
  if (!conn || recovering || conn.badKey) return;
  try {
    const info = await getJson(`${conn.base}/api/info`, 3000);
    hbFails = 0;
    if (info.app === 'music-otto' && !online) await goOnline();
  } catch {
    hbFails++;
    if (hbFails >= 2 && online) goOffline();
  }
}

function goOffline() {
  if (!online) return;
  online = false;
  setConnState();
  applyFilter();
  updateLibUi();
  // Если текущий трек уже есть на ПК — спокойно переключаемся на файл.
  const t = currentTrack();
  if (t && t.local && hasOtto && !playingLocal && audio.getAttribute('src')) {
    const pos = audio.currentTime || 0;
    const play = wantPlay;
    startLocal(t, pos, play);
  }
}

function startLocal(t, pos, play) {
  playingLocal = true;
  audio.src = window.otto.localUrl(t.local);
  audio.addEventListener('loadedmetadata', () => {
    try { audio.currentTime = pos; } catch { /* ignore */ }
    if (play) audio.play().catch(() => {});
  }, { once: true });
}

async function goOnline() {
  if (recovering || !conn) return;
  recovering = true;
  try {
    const list = await getJson(url('/api/tracks'), 30000);
    online = true;
    quiet = false;
    hbFails = 0;
    mergePhone(list);
    saveLib();
    setConnState();
    applyFilter();
    toast('Телефон подключён');

    const t = currentTrack();
    if (t && !playingLocal && audio.getAttribute('src') && (audio.error || audio.readyState < 3) && t.onPhone) {
      const pos = audio.currentTime || 0;
      const play = wantPlay;
      audio.src = url(`/api/tracks/${t.id}/stream`);
      audio.addEventListener('loadedmetadata', () => {
        try { audio.currentTime = pos; } catch { /* ignore */ }
        if (play) audio.play().catch(() => {});
      }, { once: true });
    }
    afterOnline();
  } catch (e) {
    if (e.message === 'bad-key') {
      conn.badKey = true;
      if (localCount() === 0) showConnect('Код на телефоне изменился. Введи новый код.');
      else { setConnState(); toast('Код на телефоне изменился. Нажми «Выйти» и введи новый.', 6000); }
    }
  } finally {
    recovering = false;
  }
}

// Телефон мог получить другой IP (перезапуск раздачи, другая сеть) — ищем его по имени.
function onPhoneFound(p) {
  phones.set(p.name, p);
  renderPhones();
  if (!conn || !conn.name || !p.name.includes(conn.name)) return;
  const host = `${p.host}:${p.port}`;
  if (host !== conn.host) {
    conn.host = host;
    conn.base = `http://${host}`;
    store.set('host', host);
    if (!online) heartbeat();
  }
}

// ---------- список ----------
function applyFilter() {
  tracks = visibleList();
  const q = $('#search').value.trim().toLowerCase();
  view = q
    ? tracks.filter((t) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q))
    : tracks.slice();
  renderList();
}

const DOTS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg>';

function rowHtml(t, i, cur) {
  const art = artSrc(t, 96);
  return `
    <div class="row${cur && cur.key === t.key ? ' playing' : ''}" data-i="${i}" data-k="${esc(t.key)}">
      <span class="n">${i + 1}</span>
      <span class="eq"><b></b><b></b><b></b></span>
      <div class="thumb" style="--h:${((t.id || 0) * 47) % 360}"><div class="art-ph">♪</div>${art ? `<img loading="lazy" src="${esc(art)}" alt="">` : ''}</div>
      <div style="min-width:0"><div class="rt">${esc(t.title)}</div><div class="ra">${esc(t.artist)}</div></div>
      <span class="dur">${t.local ? '<i class="pc" title="Есть на ПК"></i>' : ''}${fmt(t.duration / 1000)}</span>
      <button class="more" title="Ещё" aria-label="Ещё" aria-haspopup="menu">${DOTS}</button>
    </div>`;
}

function renderList() {
  const list = $('#list');
  const top = list.scrollTop;
  const cur = currentTrack();
  list.innerHTML = view.map((t, i) => rowHtml(t, i, cur)).join('');
  list.scrollTop = top;
  $('#empty').classList.toggle('hidden', view.length > 0);
  $('#empty').textContent = tracks.length === 0 && !online ? 'Пока нет скачанных песен. Включи телефон, и они появятся.' : 'Ничего не найдено';
  $('#count').textContent = tracks.length === view.length
    ? `${tracks.length} песен${online ? '' : ' · на ПК'}`
    : `${view.length} из ${tracks.length}`;
}

function refreshDur(key) {
  const r = lib.tracks[key];
  const el = r && document.querySelector(`.row[data-k="${CSS.escape(key)}"] .dur`);
  if (el) el.innerHTML = `${r.local ? '<i class="pc" title="Есть на ПК"></i>' : ''}${fmt(r.duration / 1000)}`;
}

// Нет обложки — убираем сломанную картинку, остаётся цветная заглушка.
document.addEventListener('error', (e) => {
  const el = e.target;
  if (el && el.tagName === 'IMG' && el.closest('.thumb, .side-art')) el.style.display = 'none';
}, true);

function markPlaying() {
  const cur = currentTrack();
  document.querySelectorAll('.row.playing').forEach((el) => el.classList.remove('playing'));
  if (!cur) return;
  const el = document.querySelector(`.row[data-k="${CSS.escape(cur.key)}"]`);
  if (el) el.classList.add('playing');
}

function scrollToPlaying() {
  const el = document.querySelector('.row.playing');
  if (el) el.scrollIntoView({ block: 'nearest' });
}

// ---------- воспроизведение ----------
function currentTrack() {
  return qi >= 0 && qi < queue.length ? queue[qi] : null;
}

function playIndex(i, pushHistory = true) {
  if (i < 0 || i >= queue.length) return;
  const t = queue[i];
  if (!canPlay(t)) { toast('Эта песня не скачана — включи телефон'); return; }
  if (pushHistory && qi >= 0) history.push(qi);
  if (history.length > 500) history.shift();
  qi = i;
  if (t.local && hasOtto) {
    playingLocal = true;
    audio.src = window.otto.localUrl(t.local);
  } else {
    playingLocal = false;
    audio.src = url(`/api/tracks/${t.id}/stream`);
  }
  wantPlay = true;
  fadeIn();
  audio.play().catch(() => { /* ошибку обработает событие error */ });
  updateNowPlaying(t);
  markPlaying();
  store.set('lastKey', t.key);
}

let fadeTimer = null;
function fadeIn() {
  clearInterval(fadeTimer);
  const ms = cget('fadeIn');
  const target = () => volume.value / 100;
  if (!ms) { audio.volume = target(); return; }
  const t0 = performance.now();
  audio.volume = 0;
  fadeTimer = setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / ms);
    audio.volume = target() * k;
    if (k >= 1) clearInterval(fadeTimer);
  }, 50);
}

function setArt(imgEl, src) {
  if (!src) { imgEl.style.display = 'none'; imgEl.removeAttribute('src'); return; }
  imgEl.style.display = '';
  imgEl.onerror = () => { imgEl.style.display = 'none'; };
  imgEl.src = src;
}

function nextPlayableAfter(from) {
  for (let i = from + 1; i < queue.length; i++) if (canPlay(queue[i])) return i;
  return -1;
}

function updateNextUp() {
  const el = $('#nextUp');
  if (!queue.length || qi < 0) { el.textContent = ''; return; }
  if (shuffle) { el.textContent = 'Далее: случайный трек'; return; }
  let ni = nextPlayableAfter(qi);
  if (ni < 0 && repeat === 'all') ni = nextPlayableAfter(-1);
  const n = ni >= 0 ? queue[ni] : null;
  el.textContent = n ? `Далее: ${n.title}${n.artist ? ' — ' + n.artist : ''}` : 'Это последний трек в очереди';
}

function updateNowPlaying(t) {
  $('#kicker').textContent = 'Сейчас играет';
  $('#sideTitle').textContent = t.title;
  $('#sideArtist').textContent = t.artist;
  $('#sideAlbum').textContent = t.album ? `· ${t.album}` : '';
  setArt($('#sideCover'), artSrc(t, 512));
  updateNextUp();
  document.title = cget('titleNow') ? `${t.title} — Music Otto` : 'Music Otto';
  if (cget('notify') && !document.hasFocus() && 'Notification' in window) {
    try {
      const art = artSrc(t, 128);
      new Notification(t.title, { body: t.artist || '', silent: true, icon: art || undefined });
    } catch { /* уведомления недоступны */ }
  }

  if ('mediaSession' in navigator) {
    const art = artSrc(t, 512);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: t.album,
      artwork: art ? [{ src: art, sizes: '512x512', type: 'image/jpeg' }] : [],
    });
  }
}

function playFromList(i) {
  queue = view.slice();
  history = [];
  qi = -1;
  playIndex(i, false);
}

function randomIndex() {
  const ok = [];
  queue.forEach((t, i) => { if (i !== qi && canPlay(t)) ok.push(i); });
  if (!ok.length) return -1;
  return ok[Math.floor(Math.random() * ok.length)];
}

const playNext = []; // ключи песен, поставленных «играть следующей»
function playNextQueued() {
  while (playNext.length) {
    const r = lib.tracks[playNext.shift()];
    if (!r || !canPlay(r)) continue;
    let i = queue.findIndex((t) => t.key === r.key);
    if (i < 0) { queue.push(r); i = queue.length - 1; }
    playIndex(i);
    return true;
  }
  return false;
}

function next(auto = false) {
  if (!queue.length && !playNext.length) return;
  if (auto && repeat === 'one') { audio.currentTime = 0; audio.play(); return; }
  if (playNextQueued()) return;
  if (shuffle) { const n = randomIndex(); if (n >= 0) { playIndex(n); return; } }
  else {
    const n = nextPlayableAfter(qi);
    if (n >= 0) { playIndex(n); return; }
    if (repeat === 'all') { const f = nextPlayableAfter(-1); if (f >= 0) { playIndex(f); return; } }
  }
  if (auto) { wantPlay = false; audio.pause(); } // конец очереди
}

function prev() {
  if (!queue.length) return;
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  if (shuffle && history.length) { playIndex(history.pop(), false); return; }
  for (let i = qi - 1; i >= 0; i--) if (canPlay(queue[i])) { playIndex(i, false); return; }
  audio.currentTime = 0;
}

function userPlay() { wantPlay = true; audio.play().catch(() => {}); }
function userPause() { wantPlay = false; audio.pause(); }

function togglePlay() {
  if (!audio.getAttribute('src')) {
    if (view.length) playFromList(0);
    return;
  }
  if (audio.paused) userPlay(); else userPause();
}

function setPlayIcon(playing) {
  $('#icoPlay').classList.toggle('hidden', playing);
  $('#icoPause').classList.toggle('hidden', !playing);
  document.body.classList.toggle('paused', !playing);
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}

// ---------- скачивание на ПК ----------
const dl = { queue: [], active: new Map(), total: 0, done: 0 };

function enqueue(keys) {
  if (!hasOtto) return;
  for (const k of keys) {
    const r = lib.tracks[k];
    if (!r || r.local || r.status !== 'visible' || !r.onPhone) continue;
    if (dl.queue.includes(k) || dl.active.has(k)) continue;
    dl.queue.push(k);
    dl.total++;
  }
  pump();
}

function enqueueMissing() {
  enqueue(Object.values(lib.tracks).filter((r) => r.status === 'visible' && r.onPhone && !r.local).map((r) => r.key));
}

function afterOnline() {
  if (lib.autoSync) enqueueMissing();
  pump();
  updateLibUi();
}

function pump() {
  while (online && conn && dl.active.size < 2 && dl.queue.length) {
    const key = dl.queue.shift();
    const r = lib.tracks[key];
    if (!r || r.local || r.status !== 'visible' || !r.onPhone) { dl.total--; continue; }
    runJob(r);
  }
  if (!dl.queue.length && !dl.active.size && dl.total > 0) {
    if (dl.done > 0) toast(`Скачано песен: ${dl.done}`);
    dl.total = 0; dl.done = 0;
  }
  queueUi();
}

async function runJob(r) {
  dl.active.set(r.key, { got: 0, total: 0 });
  let res;
  try {
    res = await window.otto.download({
      key: r.key, title: r.title, artist: r.artist,
      url: url(`/api/tracks/${r.id}/stream`),
      artUrl: url(`/api/tracks/${r.id}/art`, '&size=512'),
    });
  } catch (e) { res = { error: String(e) }; }
  dl.active.delete(r.key);
  const cur = lib.tracks[r.key];
  if (res.file && cur && cur.status === 'visible') {
    cur.local = res.file; if (!cur.customArt) cur.art = res.art || null; cur.fail = 0;
    dl.done++;
    saveLib();
    refreshDur(r.key);
  } else if (res.file && hasOtto) {
    window.otto.removeFiles([res.file, res.art]); // пока качалось, трек скрыли или удалили
    dl.total--;
  } else if (res.error === 'cancelled') {
    dl.total--;
  } else {
    r.fail = (r.fail || 0) + 1;
    if (!online || r.fail < 3) dl.queue.push(r.key);
    else dl.total--;
  }
  pump();
}

function stopDownloads() {
  dl.queue = [];
  for (const k of dl.active.keys()) window.otto.cancelDownload(k);
  dl.total = dl.active.size;
  dl.done = 0;
  toast('Скачивание остановлено');
  queueUi();
}

if (hasOtto) {
  window.otto.onProgress((p) => {
    const a = dl.active.get(p.key);
    if (a) { a.got = p.got; a.total = p.total; queueUi(); }
  });
}

let uiQueued = false;
function queueUi() {
  if (uiQueued) return;
  uiQueued = true;
  requestAnimationFrame(() => { uiQueued = false; updateLibUi(); });
}

function updateLibUi() {
  const all = Object.values(lib.tracks).filter((r) => r.status === 'visible' && (r.local || r.onPhone));
  const loc = all.filter((r) => r.local);
  const bytes = loc.reduce((s, r) => s + (r.size || 0), 0);
  $('#libStat').textContent = online
    ? `На ПК: ${loc.length} из ${all.length} песен${loc.length ? ' · ' + fmtSize(bytes) : ''}`
    : `Телефон не в сети. На ПК: ${loc.length} песен${loc.length ? ' · ' + fmtSize(bytes) : ''}`;
  const hid = Object.values(lib.tracks).filter((r) => r.status !== 'visible').length;
  $('#hiddenCount').textContent = hid ? `(${hid})` : '';
  $('#libDir').textContent = libDir;
  $('#libDir').title = libDir;
  $('#optAuto').checked = !!lib.autoSync;
  $('#dlAll').disabled = !hasOtto;

  const busy = dl.total > 0;
  $('#libProg').classList.toggle('hidden', !busy);
  if (busy) {
    let part = 0;
    let name = '';
    for (const [k, a] of dl.active) {
      if (a.total) part += a.got / a.total;
      if (!name && lib.tracks[k]) name = lib.tracks[k].title;
    }
    $('#libProgBar').style.width = `${Math.min(100, ((dl.done + part) / dl.total) * 100)}%`;
    $('#libProgText').textContent = `${dl.done} из ${dl.total}${name ? ' · ' + name : ''}${online ? '' : ' · ждёт телефон'}`;
  }
}

$('#dlAll').onclick = () => {
  lib.autoSync = true;
  saveLib();
  if (online) {
    const n = Object.values(lib.tracks).filter((r) => r.status === 'visible' && r.onPhone && !r.local).length;
    enqueueMissing();
    toast(n ? `Скачиваю песен: ${n}. Новые будут докачиваться сами.` : 'Все песни уже на ПК. Новые будут докачиваться сами.', 4500);
  } else {
    toast('Включи телефон — скачивание начнётся само.', 4500);
  }
  updateLibUi();
};
$('#dlStop').onclick = stopDownloads;
$('#optAuto').addEventListener('change', (e) => {
  lib.autoSync = e.target.checked;
  saveLib();
  if (lib.autoSync && online) enqueueMissing();
});
$('#dirChange').onclick = async () => {
  if (!hasOtto) return;
  const d = await window.otto.chooseDir();
  if (!d) return;
  libDir = d;
  updateLibUi();
  toast('Новые песни пойдут в эту папку. Уже скачанные останутся на месте.', 4500);
};
$('#dirOpen').onclick = () => { if (hasOtto) window.otto.openDir(); };

// ---------- меню ⋮: скачать, скрыть, удалить ----------
const menuEl = $('#menu');

function closeMenu() {
  menuEl.classList.add('hidden');
  document.querySelectorAll('.more.open').forEach((b) => b.classList.remove('open'));
}

function renderMenu(r, confirmDelete = false) {
  menuEl.innerHTML = '';
  const add = (label, fn, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.setAttribute('role', 'menuitem');
    if (cls) b.className = cls;
    b.onclick = (e) => { e.stopPropagation(); fn(); };
    menuEl.appendChild(b);
  };
  if (confirmDelete) {
    const n = document.createElement('div');
    n.className = 'note';
    n.textContent = r.local
      ? 'Файл будет удалён с ПК. На телефоне песня останется.'
      : 'Песня пропадёт из списка. На телефоне она останется.';
    menuEl.appendChild(n);
    add('Да, удалить', () => { closeMenu(); removeTrack(r.key); }, 'danger');
    add('Отмена', closeMenu);
    return;
  }
  if (!r.local && online && r.onPhone && hasOtto) add('Скачать на ПК', () => { closeMenu(); enqueue([r.key]); toast('Скачиваю…'); });
  if (canPlay(r)) add('Играть следующей', () => { closeMenu(); playNext.push(r.key); toast(`Следующей: ${r.title}`); });
  add('Скрыть', () => { closeMenu(); hideTrack(r.key); });
  menuEl.appendChild(document.createElement('hr'));
  add('Удалить…', () => { renderMenu(r, true); placeMenu(menuEl._btn); }, 'danger');
}

function placeMenu(btn) {
  const b = btn.getBoundingClientRect();
  const mw = menuEl.offsetWidth;
  const mh = menuEl.offsetHeight;
  const x = Math.max(8, Math.min(b.right - mw, window.innerWidth - mw - 8));
  let y = b.bottom + 4;
  if (y + mh > window.innerHeight - 8) y = Math.max(8, b.top - mh - 4);
  menuEl.style.left = `${x}px`;
  menuEl.style.top = `${y}px`;
}

function openMenu(btn, key) {
  closeMenu();
  const r = lib.tracks[key];
  if (!r) return;
  btn.classList.add('open');
  menuEl._btn = btn;
  renderMenu(r);
  menuEl.classList.remove('hidden');
  placeMenu(btn);
}

function dropFromQueueJobs(key) {
  dl.queue = dl.queue.filter((k) => k !== key);
  if (dl.active.has(key) && hasOtto) window.otto.cancelDownload(key);
}

function hideTrack(key) {
  const r = lib.tracks[key];
  if (!r) return;
  r.status = 'hidden';
  r.st = Date.now();
  dropFromQueueJobs(key);
  saveLib(true);
  applyFilter();
  updateLibUi();
  toast('Скрыто. Вернуть можно в Настройках → Скрытые и удалённые.', 4500);
}

async function removeTrack(key) {
  const r = lib.tracks[key];
  if (!r) return;
  const cur = currentTrack();
  if (cur && cur.key === key && playingLocal) {
    // Windows не даст удалить файл, пока он играет.
    wantPlay = false;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    playingLocal = false;
  }
  dropFromQueueJobs(key);
  const files = [r.local, r.art].filter(Boolean);
  if (files.length && hasOtto) await window.otto.removeFiles(files);
  r.local = null;
  r.art = null;
  r.status = 'deleted';
  r.st = Date.now();
  saveLib(true);
  applyFilter();
  updateLibUi();
  toast('Удалено. Вернуть можно в Настройках → Скрытые и удалённые.', 4500);
}

// ---------- скрытые и удалённые ----------
const dlg = $('#hiddenDlg');

function hiddenRecs() {
  return Object.values(lib.tracks).filter((r) => r.status !== 'visible').sort((a, b) => (b.st || 0) - (a.st || 0));
}

function renderHidden() {
  const items = hiddenRecs();
  const box = $('#hiddenList');
  $('#restoreAll').classList.toggle('hidden', items.length === 0);
  if (!items.length) { box.innerHTML = '<div class="empty-note">Тут пусто — всё на своих местах.</div>'; return; }
  box.innerHTML = items.map((r) => `
    <div class="hrow" data-k="${esc(r.key)}">
      <div class="ht"><div>${esc(r.title)}</div><div class="a">${esc(r.artist)}</div></div>
      <span class="badge">${r.status === 'deleted' ? 'Удалён' : 'Скрыт'}</span>
      <button class="ghost" data-restore="1">Вернуть</button>
    </div>`).join('');
}

function restore(key) {
  const r = lib.tracks[key];
  if (!r) return;
  const wasDeleted = r.status === 'deleted';
  if (!r.local && !r.onPhone && online) {
    delete lib.tracks[key];
    toast('Этой песни уже нет на телефоне');
  } else {
    r.status = 'visible';
    delete r.st;
    if (wasDeleted && lib.autoSync && online) enqueue([key]);
  }
}

function afterRestore() {
  saveLib(true);
  applyFilter();
  updateLibUi();
  renderHidden();
}

function openHidden() {
  toggleSettings(false);
  renderHidden();
  dlg.classList.remove('hidden');
}
function closeHidden() { dlg.classList.add('hidden'); }

$('#hiddenBtn').onclick = openHidden;
$('#hiddenClose').onclick = closeHidden;
dlg.addEventListener('mousedown', (e) => { if (e.target === dlg) closeHidden(); });
$('#hiddenList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-restore]');
  if (!b) return;
  restore(b.closest('.hrow').dataset.k);
  afterRestore();
});
$('#restoreAll').onclick = () => {
  for (const r of hiddenRecs()) restore(r.key);
  afterRestore();
  toast('Всё возвращено');
};

// ---------- события аудио ----------
audio.addEventListener('play', () => setPlayIcon(true));
audio.addEventListener('pause', () => setPlayIcon(false));
audio.addEventListener('ended', () => next(true));
audio.addEventListener('timeupdate', () => {
  $('#cur').textContent = fmt(audio.currentTime);
  if (!seeking && isFinite(audio.duration) && audio.duration > 0) {
    const f = audio.currentTime / audio.duration;
    $('#seekBar').value = Math.round(f * 1000);
    setRange($('#seekBar'), f);
  }
});
audio.addEventListener('durationchange', () => { $('#dur').textContent = fmt(audio.duration); });
audio.addEventListener('error', async () => {
  const t = currentTrack();
  if (!t || !audio.getAttribute('src')) return;
  if (playingLocal) {
    // Файл на ПК пропал (например, удалён вручную) или повреждён.
    const ok = !!t.local && hasOtto && await window.otto.exists(t.local);
    if (!ok) {
      t.local = null;
      t.art = null;
      saveLib();
      applyFilter();
      if (online && t.onPhone) {
        playingLocal = false;
        const play = wantPlay;
        audio.src = url(`/api/tracks/${t.id}/stream`);
        if (play) audio.play().catch(() => {});
        toast('Файл на ПК не найден, играю с телефона');
      } else {
        toast('Файл на ПК не найден');
        next(true);
      }
    } else {
      toast('Не удалось воспроизвести этот трек');
    }
    return;
  }
  if (!online || !conn) return;
  try {
    await getJson(`${conn.base}/api/info`, 3000);
    toast('Не удалось воспроизвести этот трек');
  } catch {
    hbFails = 2;
    goOffline();
  }
});

// ---------- элементы управления ----------
$('#playBtn').onclick = togglePlay;
$('#nextBtn').onclick = () => next(false);
$('#prevBtn').onclick = prev;

$('#shuffleBtn').onclick = () => {
  shuffle = !shuffle;
  $('#shuffleBtn').classList.toggle('on', shuffle);
  store.set('shuffle', shuffle);
  updateNextUp();
};

$('#repeatBtn').onclick = () => {
  repeat = repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off';
  applyRepeatUi();
  store.set('repeat', repeat);
  updateNextUp();
};

function applyRepeatUi() {
  const b = $('#repeatBtn');
  b.classList.toggle('on', repeat !== 'off');
  $('#repeatOne').classList.toggle('hidden', repeat !== 'one');
  b.title = repeat === 'off' ? 'Повтор: выкл' : repeat === 'all' ? 'Повтор: все' : 'Повтор: один трек';
}

const seekBar = $('#seekBar');
seekBar.addEventListener('input', () => {
  seeking = true;
  setRange(seekBar, seekBar.value / 1000);
  if (isFinite(audio.duration)) $('#cur').textContent = fmt((seekBar.value / 1000) * audio.duration);
});
seekBar.addEventListener('change', () => {
  if (isFinite(audio.duration)) audio.currentTime = (seekBar.value / 1000) * audio.duration;
  seeking = false;
});

const volume = $('#volume');
volume.addEventListener('input', () => {
  audio.volume = volume.value / 100;
  setRange(volume, volume.value / 100);
  store.set('volume', Number(volume.value));
});

$('#list').addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  const more = e.target.closest('.more');
  if (more) {
    e.stopPropagation();
    if (more.classList.contains('open')) closeMenu(); else openMenu(more, row.dataset.k);
    return;
  }
  if (e.detail === 1) playFromList(Number(row.dataset.i));
});
$('#list').addEventListener('scroll', closeMenu, { passive: true });
document.addEventListener('mousedown', (e) => {
  if (!menuEl.classList.contains('hidden') && !e.target.closest('#menu, .more')) closeMenu();
});
window.addEventListener('resize', closeMenu);

let searchTimer = null;
$('#search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { applyFilter(); scrollToPlaying(); }, 120);
});

$('#refreshBtn').onclick = async () => {
  if (!online || !conn) { toast('Телефон не в сети'); return; }
  try {
    const list = await getJson(url('/api/tracks', '&refresh=1'), 30000);
    mergePhone(list);
    saveLib();
    applyFilter();
    afterOnline();
    toast(`Список обновлён: ${tracks.length} песен`);
  } catch {
    toast('Не удалось обновить список');
  }
};

// «Выйти» — сменить телефон. Скачанная музыка остаётся на ПК.
$('#disconnectBtn').onclick = () => {
  conn = null; online = false; queue = []; qi = -1;
  autoRetry = false;
  store.set('auto', false);
  showConnect();
  setConnectMsg('');
};

document.addEventListener('keydown', (e) => {
  const typing = e.target.tagName === 'INPUT' && e.target.type !== 'range';
  if (typing) return;
  if ($('#player').classList.contains('hidden')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.code === 'ArrowRight') audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5);
  else if (e.code === 'ArrowLeft') audio.currentTime = Math.max(0, audio.currentTime - 5);
});

if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', userPlay);
  ms.setActionHandler('pause', userPause);
  ms.setActionHandler('previoustrack', prev);
  ms.setActionHandler('nexttrack', () => next(false));
  ms.setActionHandler('seekto', (d) => { if (d.seekTime != null) audio.currentTime = d.seekTime; });
}

// ---------- поиск телефонов ----------
const phones = new Map();

function renderPhones() {
  const box = $('#phones');
  if (!phones.size) {
    box.innerHTML = '<span class="muted">Пока не найдено. Запусти сервер на телефоне или введи адрес вручную.</span>';
    return;
  }
  box.innerHTML = '';
  for (const p of phones.values()) {
    const b = document.createElement('button');
    b.className = 'phone-btn';
    b.innerHTML = `${esc(p.name)}<small>${esc(p.host)}:${p.port}</small>`;
    b.onclick = () => {
      $('#host').value = `${p.host}:${p.port}`;
      $('#key').focus();
    };
    box.appendChild(b);
  }
}

if (window.otto) {
  window.otto.onPhoneUp(onPhoneFound);
  window.otto.onPhoneDown((p) => { phones.delete(p.name); renderPhones(); });
}
setTimeout(() => { if (!phones.size) renderPhones(); }, 3000);

// ---------- старт ----------
$('#connectBtn').onclick = () => {
  autoRetry = false;
  clearTimeout(retryTimer);
  connect($('#host').value, $('#key').value);
};
$('#offlineBtn').onclick = () => {
  autoRetry = false;
  clearTimeout(retryTimer);
  const host = parseHost($('#host').value || '');
  const key = $('#key').value;
  if (host && /^\d{6}$/.test(key)) { store.set('host', host); store.set('key', key); }
  enterOffline();
};
$('#key').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#connectBtn').click(); });
$('#host').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#key').focus(); });
for (const id of ['#host', '#key']) {
  $(id).addEventListener('input', () => { autoRetry = false; clearTimeout(retryTimer); });
}

(async function init() {
  const vol = store.get('volume', 80);
  volume.value = vol;
  audio.volume = vol / 100;
  setRange(volume, vol / 100);
  setRange(seekBar, 0);
  shuffle = store.get('shuffle', false);
  $('#shuffleBtn').classList.toggle('on', shuffle);
  repeat = store.get('repeat', 'off');
  applyRepeatUi();
  document.body.classList.add('paused');
  document.body.classList.toggle('lib-open', store.get('lib', window.innerWidth > 1000));

  const host = store.get('host', '');
  const key = store.get('key', '');
  $('#host').value = host;
  $('#key').value = key;

  if (hasOtto) {
    try {
      const r = await window.otto.loadLibrary();
      libDir = r.dir || '';
      if (r.data && r.data.tracks) lib = { autoSync: !!r.data.autoSync, tracks: r.data.tracks, playlists: r.data.playlists || {} };
    } catch { /* начнём с пустой библиотеки */ }
  }
  updateLibUi();

  // Есть скачанная музыка — заходим сразу, телефон ищем в фоне.
  if (localCount() > 0) { enterOffline(); return; }
  // Иначе, как раньше: ждём телефон на экране подключения.
  if (host && key && store.get('auto', true)) {
    autoRetry = true;
    connect(host, key, true);
  }
})();

// ---------- список песен: показать / скрыть ----------
$('#libBtn').onclick = () => {
  const open = document.body.classList.toggle('lib-open');
  store.set('lib', open);
  setTimeout(scrollToPlaying, 50);
};

// ---------- анализатор спектра ----------
const cv = $('#spectrum');
const gfx = cv.getContext('2d');
const MAX_BARS = 128;
const level = new Float32Array(MAX_BARS);
const peak = new Float32Array(MAX_BARS);
let actx = null;
let analyser = null;
let eqNodes = null;
let freq = null;
let accentRgb = '255,255,255';

// Параметры спектра задаются в настройках (см. CUSTOM ниже).
const spec = { style: 'bars', pos: 'bottom', bars: 64, gain: 1, smooth: 0.78, gap: 5, alpha: 0.55, round: false, peaks: false, outline: false, rgb: '255,255,255' };

function initAudioGraph() {
  if (actx) return;
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    const src = actx.createMediaElementSource(audio);
    const mk = (type, f, q) => { const n = actx.createBiquadFilter(); n.type = type; n.frequency.value = f; if (q) n.Q.value = q; return n; };
    eqNodes = { low: mk('lowshelf', 200), mid: mk('peaking', 1000, 0.9), high: mk('highshelf', 4000) };
    analyser = actx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = spec.smooth * 0.4;
    src.connect(eqNodes.low);
    eqNodes.low.connect(eqNodes.mid);
    eqNodes.mid.connect(eqNodes.high);
    eqNodes.high.connect(analyser);
    analyser.connect(actx.destination);
    freq = new Uint8Array(analyser.frequencyBinCount);
    applyEq();
  } catch {
    actx = null;
    analyser = null;
    eqNodes = null;
  }
}

audio.addEventListener('play', () => {
  initAudioGraph();
  if (actx && actx.state === 'suspended') actx.resume().catch(() => {});
});

function resizeSpectrum() {
  const r = cv.getBoundingClientRect();
  const d = window.devicePixelRatio || 1;
  cv.width = Math.max(1, Math.round(r.width * d));
  cv.height = Math.max(1, Math.round(r.height * d));
}
window.addEventListener('resize', resizeSpectrum);

// Значение 0..1 для полосы от доли frac до fracEnd (0 — басы, 1 — верха). Полосы по логарифмической шкале частот, как слышит ухо.
const SPEC_FMIN = 35, SPEC_FMAX = 15000;
function bandValue(frac, fracEnd) {
  const n = freq.length;
  const binHz = ((actx && actx.sampleRate) || 44100) / (n * 2);
  const ratio = SPEC_FMAX / SPEC_FMIN;
  const f0 = SPEC_FMIN * Math.pow(ratio, frac);
  const f1 = SPEC_FMIN * Math.pow(ratio, Math.min(1, fracEnd));
  const lo = f0 / binHz, hi = f1 / binHz;
  let m = 0;
  if (hi - lo < 1) { // узкая полоса (басы): плавно между соседними бинами
    const c = (lo + hi) / 2, i = Math.floor(c), t = c - i;
    m = (freq[Math.min(n - 1, i)] || 0) * (1 - t) + (freq[Math.min(n - 1, i + 1)] || 0) * t;
  } else {
    for (let b = Math.floor(lo); b <= Math.min(n - 1, Math.ceil(hi)); b++) if (freq[b] > m) m = freq[b];
  }
  m += Math.log2(f0 / 100) * 11; // в музыке верха тише: подтягиваем (~3 дБ на октаву)
  return Math.max(0, Math.min(1, (m - 90) / 165));
}
let specAgc = 0.5; // «автогромкость» спектра: столбики одинаково живо двигаются и на тихой, и на громкой музыке

// Рисует одну «половину» спектра от линии base: dir = 1 вверх, -1 вниз; k — доля высоты.
function paintSpectrum(base, dir, k, tops, w, h, d) {
  const N = spec.bars;
  const margin = 24 * d;
  const gap = spec.gap * d;
  const barW = Math.max(1, (w - margin * 2 - gap * (N - 1)) / N);
  const reach = h * 0.8 * k;
  const grad = gfx.createLinearGradient(0, base, 0, base - dir * reach);
  grad.addColorStop(0, `rgba(${spec.rgb},${spec.alpha})`);
  grad.addColorStop(1, `rgba(${spec.rgb},${Math.max(0.02, spec.alpha * 0.08)})`);
  gfx.fillStyle = grad;
  gfx.strokeStyle = `rgba(${spec.rgb},${Math.min(1, spec.alpha + 0.3)})`;
  gfx.lineWidth = Math.max(1, d * (spec.outline ? 1.5 : 2));
  const X = (i) => margin + i * (barW + gap) + barW / 2;
  const Y = (i) => base - dir * tops[i] * k;

  if (spec.style === 'line') {
    gfx.beginPath();
    gfx.moveTo(margin, base);
    for (let i = 0; i < N; i++) {
      if (i === 0) gfx.lineTo(X(0), Y(0));
      else gfx.quadraticCurveTo(X(i - 1), Y(i - 1), (X(i - 1) + X(i)) / 2, (Y(i - 1) + Y(i)) / 2);
    }
    gfx.lineTo(w - margin, base);
    gfx.closePath();
    if (!spec.outline) gfx.fill();
    gfx.stroke();
  } else if (spec.style === 'dots') {
    const r = Math.max(1.5 * d, Math.min(barW / 2, 6 * d));
    const step = r * 2 + 3 * d;
    gfx.fillStyle = `rgb(${spec.rgb})`;
    gfx.strokeStyle = `rgb(${spec.rgb})`;
    for (let i = 0; i < N; i++) {
      const cnt = Math.max(1, Math.floor((tops[i] * k) / step));
      for (let j = 0; j < cnt; j++) {
        gfx.globalAlpha = Math.min(1, (0.25 + 0.6 * (1 - j / Math.max(cnt, 6))) * (spec.alpha / 0.55));
        gfx.beginPath();
        gfx.arc(X(i), base - dir * (r + j * step), r, 0, Math.PI * 2);
        if (spec.outline) gfx.stroke(); else gfx.fill();
      }
    }
    gfx.globalAlpha = 1;
  } else {
    for (let i = 0; i < N; i++) {
      const bh = tops[i] * k;
      const x = margin + i * (barW + gap);
      const y = dir > 0 ? base - bh : base;
      gfx.beginPath();
      if (spec.round && gfx.roundRect) gfx.roundRect(x, y, barW, bh, Math.min(barW / 2, 8 * d));
      else gfx.rect(x, y, barW, bh);
      if (spec.outline) gfx.stroke(); else gfx.fill();
    }
  }
  if (spec.peaks && spec.style !== 'line') {
    gfx.fillStyle = `rgba(${spec.rgb},${Math.min(1, spec.alpha + 0.35)})`;
    for (let i = 0; i < N; i++) {
      const py = base - dir * (peak[i] * k + 5 * d);
      gfx.fillRect(margin + i * (barW + gap), dir > 0 ? py : py - 3 * d, barW, 3 * d);
    }
  }
}

function drawSpectrum() {
  requestAnimationFrame(drawSpectrum);
  if (document.hidden || $('#player').classList.contains('hidden')) return;
  if (document.body.classList.contains('no-spectrum')) return;
  if (cv.width < 2) resizeSpectrum();
  // высота зоны меняется настройкой — подгоняем холст
  const r = cv.getBoundingClientRect();
  const d = window.devicePixelRatio || 1;
  if (Math.abs(cv.height - Math.round(r.height * d)) > 1 || Math.abs(cv.width - Math.round(r.width * d)) > 1) resizeSpectrum();

  const w = cv.width;
  const h = cv.height;
  gfx.clearRect(0, 0, w, h);

  const playing = !audio.paused && !audio.ended;
  const live = !!analyser && playing;
  if (live) analyser.getByteFrequencyData(freq);

  const N = spec.bars;
  const tops = new Float32Array(N);
  const raw = new Float32Array(N);
  let rawMax = 0;
  if (live) {
    for (let i = 0; i < N; i++) {
      // зеркальный вид: басы в центре, верха по краям
      const frac = spec.style === 'mirror' ? Math.abs((2 * i) / (N - 1) - 1) : i / N;
      raw[i] = bandValue(frac, frac + 1 / N);
      if (raw[i] > rawMax) rawMax = raw[i];
    }
    specAgc = Math.max(0.5, rawMax, specAgc * 0.995);
  }
  const rel = 0.06 + (1 - spec.smooth) * 0.4;
  for (let i = 0; i < N; i++) {
    const target = live ? Math.max(0.03, Math.min(1, (raw[i] / specAgc) * 0.95 * spec.gain)) : 0.03;
    level[i] += (target - level[i]) * (target > level[i] ? 0.75 : rel);
    tops[i] = Math.min(h * 0.8, Math.pow(level[i], 1.15) * h * 0.74 + 4 * d);
    peak[i] = Math.max(tops[i], peak[i] - h * 0.004);
  }

  if (spec.style === 'radial' || spec.style === 'sun') {
    // круговой спектр: столбики расходятся от центра (идея из audioMotion, код свой)
    const cx = w / 2, cy = h / 2, r0 = Math.min(w, h) * 0.22, N2 = spec.bars;
    gfx.lineCap = 'round';
    gfx.lineWidth = Math.max(2, (Math.PI * 2 * r0) / N2 * 0.55);
    gfx.strokeStyle = `rgba(${spec.rgb},${spec.alpha})`;
    for (let i = 0; i < N2; i++) {
      const ang = (i / N2) * Math.PI * 2 - Math.PI / 2;
      const len = tops[i] * (spec.style === 'sun' ? 0.9 : 0.6);
      gfx.beginPath();
      gfx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
      gfx.lineTo(cx + Math.cos(ang) * (r0 + len), cy + Math.sin(ang) * (r0 + len));
      gfx.stroke();
    }
    return;
  }
  if (spec.pos === 'center') {
    paintSpectrum(h / 2, 1, 0.5, tops, w, h, d);
    paintSpectrum(h / 2, -1, 0.5, tops, w, h, d);
  } else {
    paintSpectrum(h, 1, 1, tops, w, h, d);
  }
}
requestAnimationFrame(drawSpectrum);

// ---------- настройки: темы, стекло ----------
const DEFAULT_SETTINGS = { theme: 'spectrum', glass: false, blur: 22, dim: 50, spectrum: true, custom: {} };
let settings = { ...DEFAULT_SETTINGS, ...store.get('settings', {}) };
if (!settings.custom || typeof settings.custom !== 'object') settings.custom = {};
if (!['spectrum', 'drawing', 'custom'].includes(settings.theme)) settings.theme = 'spectrum';
const bgVideo = $('#bgVideo');
const bgImg = $('#bgImg');

// Текущий набор своих настроек (общий или отдельный для темы).
function cs() {
  if (!settings.perTheme) return settings.custom;
  settings.customBy = settings.customBy || {};
  return (settings.customBy[settings.theme] = settings.customBy[settings.theme] || { ...settings.custom });
}
function setAllCustom(o) {
  if (settings.perTheme) { settings.customBy = settings.customBy || {}; settings.customBy[settings.theme] = o; } else settings.custom = o;
}

function applySettings() {
  const b = document.body;
  const customBg = settings.theme === 'custom' && settings.bgFile && hasOtto;
  if (settings.theme === 'custom' && !customBg) settings.theme = 'spectrum';
  b.classList.toggle('theme-spectrum', settings.theme === 'spectrum');
  b.classList.toggle('theme-drawing', settings.theme === 'drawing' || !!customBg);
  b.classList.toggle('theme-custom', !!customBg);
  b.classList.toggle('glass', !!settings.glass);
  b.classList.toggle('no-spectrum', !settings.spectrum);
  b.style.setProperty('--glass-blur', `${settings.blur}px`);
  b.style.setProperty('--dim', String(settings.dim / 100));

  // Видео/картинку на фоне держим только в темах, где они нужны, иначе освобождаем ресурсы.
  let want = null;
  if (settings.theme === 'drawing') want = { kind: 'video', src: 'themes/drawing.webm', poster: 'themes/drawing-poster.jpg' };
  else if (customBg) want = { kind: settings.bgFile.kind, src: window.otto.localUrl(settings.bgFile.path), poster: '' };
  if (want && want.kind === 'video') {
    if (bgVideo.getAttribute('src') !== want.src) {
      if (want.poster) bgVideo.setAttribute('poster', want.poster); else bgVideo.removeAttribute('poster');
      bgVideo.src = want.src;
    }
    bgVideo.play().catch(() => {});
  } else if (bgVideo.getAttribute('src')) {
    bgVideo.pause();
    bgVideo.removeAttribute('src');
    bgVideo.load();
  }
  if (want && want.kind === 'image') { if (bgImg.getAttribute('src') !== want.src) bgImg.src = want.src; }
  else if (bgImg.getAttribute('src')) bgImg.removeAttribute('src');

  document.querySelectorAll('.theme-card').forEach((c) => {
    c.setAttribute('aria-pressed', String(c.dataset.theme === settings.theme));
  });
  $('#optGlass').checked = !!settings.glass;
  $('#optSpectrum').checked = !!settings.spectrum;
  $('#optBlur').value = settings.blur;
  $('#optDim').value = settings.dim;
  applyCustom();
  setRange($('#optBlur'), (settings.blur - 4) / 36);
  setRange($('#optDim'), settings.dim / 85);
}

function saveSettings() {
  store.set('settings', settings);
  applySettings();
}

document.querySelectorAll('.theme-card').forEach((c) => {
  c.addEventListener('click', () => {
    if (c.dataset.theme === 'custom' && !settings.bgFile) { ACTIONS.pickBg(); return; }
    settings.theme = c.dataset.theme;
    saveSettings();
  });
});
$('#optGlass').addEventListener('change', (e) => { settings.glass = e.target.checked; saveSettings(); });
$('#optSpectrum').addEventListener('change', (e) => { settings.spectrum = e.target.checked; saveSettings(); });
$('#optBlur').addEventListener('input', (e) => { settings.blur = Number(e.target.value); saveSettings(); });
$('#optDim').addEventListener('input', (e) => { settings.dim = Number(e.target.value); saveSettings(); });

const panel = $('#settings');
function toggleSettings(open) {
  const show = open ?? panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !show);
  $('#settingsBtn').setAttribute('aria-expanded', String(show));
  document.body.classList.toggle('settings-open', show);
  if (show) updateLibUi();
}
$('#settingsBtn').onclick = () => toggleSettings();
$('#settingsClose').onclick = () => toggleSettings(false);
document.addEventListener('mousedown', (e) => {
  if (!panel.classList.contains('hidden') && !e.target.closest('#settings, #settingsBtn')) toggleSettings(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { toggleSettings(false); closeMenu(); closeHidden(); } });
$('#setSearch').addEventListener('input', filterSettings);

// Не крутим видео, пока окно свёрнуто.
document.addEventListener('visibilitychange', () => {
  if (!bgVideo.getAttribute('src')) return;
  if (document.hidden) bgVideo.pause(); else bgVideo.play().catch(() => {});
});

// ---------- кастомизация ----------
// Чтобы добавить новую настройку, достаточно дописать строку в CUSTOM и применить её в applyCustom().
// type: seg (кнопки выбора) | swatch (цвета, custom:true — ещё и свой цвет) | range (ползунок) | toggle (переключатель)
//       actions (кнопки: значение — набор настроек или имя действия из ACTIONS)
const SWATCH_BG = [['#000000', 'Чёрный'], ['#0d0d0f', 'Графит'], ['#0a1020', 'Ночь'], ['#140a1a', 'Слива'], ['#0a1510', 'Лес'], ['#1a0c0c', 'Уголь']];
const SWATCH_ACCENT = [['#ffffff', 'Белый'], ['#cfcfcf', 'Серебро'], ['#ffd166', 'Янтарь'], ['#ff9f6b', 'Закат'], ['#ffadc7', 'Роза'], ['#d2a8ff', 'Сирень'], ['#7ee0ff', 'Лёд'], ['#b7f5a6', 'Мята']];

const PRESETS = [
  ['classic', 'Классика', {}],
  ['neon', 'Неон', { accent: '#7ee0ff', specStyle: 'mirror', specBars: 96, specRound: true, specPeaks: true, specAlpha: 90, cover: 'round', glow: 150 }],
  ['minimal', 'Минимализм', { density: 'roomy', specStyle: 'line', specArea: 30, glow: 0, cover: 'sharp', showKicker: false, showNextUp: false, showCount: false, titleWeight: '500' }],
  ['cinema', 'Кинозал', { coverSize: 300, titleSize: 72, specArea: 62, vignette: 60, density: 'compact', listWidth: 360, bgColor: '#05060a' }],
  ['retro', 'Ретро', { font: 'mono', accent: '#ffd166', textTone: 'warm', specStyle: 'dots', specBars: 48, bgColor: '#140a05', radius: 4, cover: 'sharp' }],
  ['party', 'Вечеринка', { accent: '#ffadc7', specStyle: 'bars', specBars: 48, specGap: 2, specGain: 150, specPeaks: true, specRound: true, glow: 150, specAlpha: 95 }],
];

const CUSTOM = [
  { id: 'presets', title: 'Пресеты стиля', items: [
    { id: '_preset', type: 'actions', label: 'Готовые', options: PRESETS.map(([k, n, v]) => [k, n, v]), reset: true },
  ] },
  { id: 'colors', title: 'Цвета', items: [
    { id: 'accent', type: 'swatch', label: 'Акцент', def: '#ffffff', custom: true, options: SWATCH_ACCENT },
    { id: 'bgColor', type: 'swatch', label: 'Фон', def: '#000000', custom: true, options: SWATCH_BG },
    { id: 'textTone', type: 'seg', label: 'Текст', def: 'white', options: [['white', 'Белый'], ['warm', 'Тёплый'], ['cool', 'Холодный']] },
    { id: 'glow', type: 'range', label: 'Свечение', min: 0, max: 150, step: 10, def: 100, unit: '%' },
    { id: 'vignette', type: 'range', label: 'Виньетка', min: 0, max: 90, step: 5, def: 0, unit: '%' },
    { id: 'grain', type: 'range', label: 'Зерно', min: 0, max: 60, step: 2, def: 16, unit: '%' },
  ] },
  { id: 'layout', title: 'Размеры и форма', items: [
    { id: 'scale', type: 'range', label: 'Масштаб', min: 80, max: 140, step: 5, def: 100, unit: '%' },
    { id: 'font', type: 'seg', label: 'Шрифт', def: 'manrope', options: [['manrope', 'Manrope'], ['segoe', 'Segoe'], ['mono', 'Mono'], ['serif', 'Serif']] },
    { id: 'titleSize', type: 'range', label: 'Название', min: 24, max: 96, step: 2, def: 60, unit: 'px' },
    { id: 'titleWeight', type: 'seg', label: 'Толщина', def: '800', options: [['300', 'Тонко'], ['500', 'Средне'], ['800', 'Жирно']] },
    { id: 'cover', type: 'seg', label: 'Обложка', def: 'square', options: [['square', 'Скруглённая'], ['sharp', 'Острая'], ['round', 'Круг'], ['hidden', 'Нет']] },
    { id: 'coverSize', type: 'range', label: 'Размер обложки', min: 110, max: 380, step: 10, def: 230, unit: 'px' },
    { id: 'radius', type: 'range', label: 'Скругления', min: 0, max: 30, step: 2, def: 14, unit: 'px' },
    { id: 'listSide', type: 'seg', label: 'Список', def: 'right', options: [['right', 'Справа'], ['left', 'Слева']] },
    { id: 'listWidth', type: 'range', label: 'Ширина списка', min: 300, max: 620, step: 20, def: 420, unit: 'px' },
    { id: 'density', type: 'seg', label: 'Плотность', def: 'normal', options: [['compact', 'Плотно'], ['normal', 'Обычно'], ['roomy', 'Свободно']] },
    { id: 'padX', type: 'range', label: 'Поля', min: 10, max: 90, step: 5, def: 40, unit: 'px' },
  ] },
  { id: 'show', title: 'Что показывать', items: [
    { id: 'showKicker', type: 'toggle', label: 'Надпись «Сейчас играет»', def: true },
    { id: 'showAlbum', type: 'toggle', label: 'Альбом рядом с исполнителем', def: true },
    { id: 'showNextUp', type: 'toggle', label: 'Подпись «Далее»', def: true },
    { id: 'showTime', type: 'toggle', label: 'Время трека', def: true },
    { id: 'showRowArtist', type: 'toggle', label: 'Исполнитель в списке', def: true },
    { id: 'showCount', type: 'toggle', label: 'Число песен', def: true },
    { id: 'showBrand', type: 'toggle', label: 'Название «Music Otto»', def: true },
    { id: 'showConn', type: 'toggle', label: 'Плашка связи с телефоном', def: true },
    { id: 'showVol', type: 'toggle', label: 'Ползунок громкости', def: true },
  ] },
  { id: 'spectrum', title: 'Спектр', items: [
    { id: 'specStyle', type: 'seg', label: 'Вид', def: 'bars', options: [['bars', 'Столбики'], ['mirror', 'Зеркало'], ['line', 'Волна'], ['dots', 'Точки'], ['radial', 'Круг'], ['sun', 'Солнце']] },
    { id: 'specPos', type: 'seg', label: 'Положение', def: 'bottom', options: [['bottom', 'Снизу'], ['center', 'По центру'], ['top', 'Сверху']] },
    { id: 'specColor', type: 'swatch', label: 'Цвет', def: 'accent', custom: true, options: [['accent', 'Как акцент'], ...SWATCH_ACCENT.slice(0, 1), ...SWATCH_ACCENT.slice(2)] },
    { id: 'specBars', type: 'range', label: 'Количество', min: 24, max: 128, step: 8, def: 64, unit: '' },
    { id: 'specArea', type: 'range', label: 'Высота зоны', min: 20, max: 100, step: 2, def: 48, unit: '%' },
    { id: 'specGain', type: 'range', label: 'Чувствительность', min: 50, max: 250, step: 10, def: 100, unit: '%' },
    { id: 'specSmooth', type: 'range', label: 'Плавность', min: 0, max: 95, step: 5, def: 78, unit: '%' },
    { id: 'specGap', type: 'range', label: 'Просвет', min: 0, max: 12, step: 1, def: 5, unit: 'px' },
    { id: 'specAlpha', type: 'range', label: 'Яркость', min: 10, max: 100, step: 5, def: 55, unit: '%' },
    { id: 'specRound', type: 'toggle', label: 'Скруглённые столбики', def: false },
    { id: 'specPeaks', type: 'toggle', label: 'Падающие «пики»', def: false },
    { id: 'specOutline', type: 'toggle', label: 'Только контур', def: false },
  ] },
  { id: 'eq', title: 'Звук и эквалайзер', items: [
    { id: '_eq', type: 'actions', label: 'Пресет', options: [
      ['flat', 'Ровно', { eqBass: 0, eqMid: 0, eqTreble: 0 }], ['bass', 'Бас', { eqBass: 7, eqMid: -1, eqTreble: 1 }],
      ['vocal', 'Вокал', { eqBass: -2, eqMid: 4, eqTreble: 2 }], ['bright', 'Чётко', { eqBass: -1, eqMid: 1, eqTreble: 6 }]] },
    { id: 'eqPower', type: 'seg', label: 'Сила эквалайзера', def: 'low', options: [['low', 'Низкая'], ['mid', 'Средняя'], ['high', 'Высокая'], ['max', 'Максимум']] },
    { id: 'eqLimiter', type: 'toggle', label: 'Защита от перегруза (на телефоне)', def: true },
    { id: 'eqBass', type: 'range', label: 'Басы', min: -12, max: 12, step: 1, def: 0, unit: ' дБ' },
    { id: 'eqMid', type: 'range', label: 'Середина', min: -12, max: 12, step: 1, def: 0, unit: ' дБ' },
    { id: 'eqTreble', type: 'range', label: 'Верха', min: -12, max: 12, step: 1, def: 0, unit: ' дБ' },
    { id: 'speed', type: 'seg', label: 'Скорость', def: '1', options: [['0.75', '0.75×'], ['1', '1×'], ['1.25', '1.25×'], ['1.5', '1.5×'], ['2', '2×']] },
    { id: 'keepPitch', type: 'toggle', label: 'Сохранять тон при другой скорости', def: true },
    { id: 'fadeIn', type: 'range', label: 'Плавный старт', min: 0, max: 3000, step: 100, def: 0, unit: ' мс' },
  ] },
  { id: 'bg', title: 'Фон', items: [
    { id: '_bg', type: 'actions', label: 'Свой фон', options: [['pickBg', 'Выбрать файл…', 'pickBg'], ['clearBg', 'Убрать', 'clearBg']] },
    { id: 'bgBlur', type: 'range', label: 'Размытие', min: 0, max: 30, step: 1, def: 0, unit: 'px' },
    { id: 'bgBright', type: 'range', label: 'Яркость', min: 40, max: 140, step: 5, def: 100, unit: '%' },
    { id: 'bgSat', type: 'range', label: 'Насыщенность', min: 0, max: 150, step: 5, def: 100, unit: '%' },
  ] },
  { id: 'window', title: 'Окно и поведение', items: [
    { id: 'onTop', type: 'toggle', label: 'Поверх всех окон', def: false },
    { id: 'winOpacity', type: 'range', label: 'Прозрачность окна', min: 40, max: 100, step: 5, def: 100, unit: '%' },
    { id: 'autostart', type: 'toggle', label: 'Запускать вместе с Windows', def: false },
    { id: 'notify', type: 'toggle', label: 'Уведомление при смене песни', def: false },
    { id: 'titleNow', type: 'toggle', label: 'Название песни в заголовке окна', def: true },
    { id: 'toasts', type: 'toggle', label: 'Всплывающие подсказки', def: true },
    { id: 'reduceMotion', type: 'toggle', label: 'Без анимаций интерфейса', def: false },
    { id: 'autoUpdate', type: 'toggle', label: 'Скачивать обновления сами', def: true },
  ] },
  { id: 'backup', title: 'Копия настроек', items: [
    { id: '_backup', type: 'actions', label: 'Перенос', options: [['copy', 'Скопировать', 'copy'], ['paste', 'Вставить', 'paste'], ['resetAll', 'Сбросить всё', 'resetAll']] },
  ] },
];

const FONTS = {
  manrope: '"Manrope", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  segoe: '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  mono: '"JetBrains Mono", Consolas, ui-monospace, monospace',
  serif: 'Georgia, "Times New Roman", serif',
};
const TONES = { white: ['#ffffff', '#e8e8e8'], warm: ['#fff4e0', '#efe2cc'], cool: ['#eaf6ff', '#d6e6f2'] };

function cget(id) {
  const v = cs()[id];
  if (v !== undefined) return v;
  for (const g of CUSTOM) for (const it of g.items) if (it.id === id) return it.def;
  return undefined;
}

function hexToRgb(h) {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
  if (!m) return '255,255,255';
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
}

let lastAuto = null;
let lastWin = {};
function winSet(k, v) {
  if (!hasOtto || !window.otto.winSet || lastWin[k] === v) return;
  lastWin[k] = v;
  window.otto.winSet(k, v);
}

function applyEq() {
  const k = { low: 1, mid: 1.6, high: 2.4, max: 3.5 }[cget('eqPower')] || 1;
  if (window.__eqHook) window.__eqHook(cget('eqBass') * k, cget('eqMid') * k, cget('eqTreble') * k, k, !!cget('eqLimiter'));
  if (!eqNodes) return;
  eqNodes.low.gain.value = cget('eqBass') * k;
  eqNodes.mid.gain.value = cget('eqMid') * k;
  eqNodes.high.gain.value = cget('eqTreble') * k;
}

function applyCustom() {
  const b = document.body;
  const set = (k, v) => b.style.setProperty(k, v);
  const accent = cget('accent');
  accentRgb = hexToRgb(accent);
  set('--accent', accent);
  set('--accent-rgb', accentRgb);
  set('--bg', cget('bgColor'));
  const tone = TONES[cget('textTone')] || TONES.white;
  set('--text', tone[0]);
  set('--soft', tone[1]);
  set('--glow', String(cget('glow') / 100));
  set('--vig', String(cget('vignette') / 100));
  set('--grain-o', String(cget('grain') / 100));
  set('--font', FONTS[cget('font')] || FONTS.manrope);
  set('--title-size', `${cget('titleSize')}px`);
  set('--title-weight', cget('titleWeight'));
  set('--cover-size', `${cget('coverSize')}px`);
  set('--rad', `${cget('radius')}px`);
  set('--lib-w', `${cget('listWidth')}px`);
  set('--pad-x', `${cget('padX')}px`);
  set('--spec-h', `${cget('specArea')}%`);
  set('--bg-blur', `${cget('bgBlur')}px`);
  set('--bg-scale', cget('bgBlur') > 0 ? '1.12' : '1');
  set('--bg-bright', String(cget('bgBright') / 100));
  set('--bg-sat', String(cget('bgSat') / 100));
  set('--row-py', { compact: '3px', normal: '6px', roomy: '11px' }[cget('density')] || '6px');

  const scale = cget('scale') / 100;
  if (hasOtto && window.otto.setZoom) window.otto.setZoom(scale);
  else document.documentElement.style.zoom = String(scale);

  const cover = cget('cover');
  b.classList.toggle('cover-round', cover === 'round');
  b.classList.toggle('cover-sharp', cover === 'sharp');
  b.classList.toggle('cover-hidden', cover === 'hidden');
  b.classList.toggle('list-left', cget('listSide') === 'left');
  b.classList.toggle('no-anim', !!cget('reduceMotion'));
  b.classList.toggle('hide-kicker', !cget('showKicker'));
  b.classList.toggle('hide-album', !cget('showAlbum'));
  b.classList.toggle('hide-nextup', !cget('showNextUp'));
  b.classList.toggle('hide-time', !cget('showTime'));
  b.classList.toggle('hide-rowartist', !cget('showRowArtist'));
  b.classList.toggle('hide-count', !cget('showCount'));
  b.classList.toggle('hide-brand', !cget('showBrand'));
  b.classList.toggle('hide-conn', !cget('showConn'));
  b.classList.toggle('hide-vol', !cget('showVol'));
  const pos = cget('specPos');
  b.classList.toggle('spec-top', pos === 'top');
  b.classList.toggle('spec-center', pos === 'center');

  spec.style = cget('specStyle');
  spec.pos = pos;
  spec.bars = Math.max(8, Math.min(MAX_BARS, cget('specBars')));
  spec.gain = cget('specGain') / 100;
  spec.smooth = cget('specSmooth') / 100;
  spec.gap = cget('specGap');
  spec.alpha = cget('specAlpha') / 100;
  spec.round = !!cget('specRound');
  spec.peaks = !!cget('specPeaks');
  spec.outline = !!cget('specOutline');
  const sc = cget('specColor');
  spec.rgb = sc === 'accent' ? accentRgb : hexToRgb(sc);
  if (analyser) analyser.smoothingTimeConstant = spec.smooth * 0.4;
  applyEq();

  const speed = Number(cget('speed')) || 1;
  audio.defaultPlaybackRate = speed;
  audio.playbackRate = speed;
  audio.preservesPitch = !!cget('keepPitch');

  const auto = !!cget('autoUpdate');
  if (hasOtto && window.otto.updSetAuto && auto !== lastAuto) { lastAuto = auto; window.otto.updSetAuto(auto); }
  winSet('top', !!cget('onTop'));
  winSet('opacity', cget('winOpacity') / 100);
  winSet('autostart', !!cget('autostart'));
}

function setCustom(id, value) {
  cs()[id] = value;
  store.set('settings', settings);
  applyCustom();
  markCustom();
}

function markCustom() {
  document.querySelectorAll('#customRoot [data-cid]').forEach((el) => {
    if (el.dataset.kind === 'btn') el.setAttribute('aria-pressed', String(el.dataset.val === String(cget(el.dataset.cid))));
  });
}

// Действия-кнопки (тип actions со строкой вместо набора значений).
const ACTIONS = {
  async pickBg() {
    if (!hasOtto || !window.otto.chooseBackground) { toast('Свой фон выбирается в установленной программе'); return; }
    const r = await window.otto.chooseBackground();
    if (!r) return;
    if (r.error) { toast(r.error, 5000); return; }
    if (settings.bgFile && settings.bgFile.path !== r.path) window.otto.removeFiles([settings.bgFile.path]);
    settings.bgFile = { path: r.path, kind: r.kind };
    settings.theme = 'custom';
    saveSettings();
    toast('Фон установлен. Яркость и размытие — ниже.');
  },
  clearBg() {
    if (settings.bgFile && hasOtto) window.otto.removeFiles([settings.bgFile.path]);
    settings.bgFile = null;
    if (settings.theme === 'custom') settings.theme = 'spectrum';
    saveSettings();
  },
  async copy() {
    try { await navigator.clipboard.writeText(JSON.stringify({ otto: 1, custom: settings.custom, glass: settings.glass, blur: settings.blur, dim: settings.dim, spectrum: settings.spectrum })); toast('Настройки скопированы. Вставь их на другом ПК.'); }
    catch { toast('Не удалось скопировать'); }
  },
  async paste() {
    try {
      const d = JSON.parse(await navigator.clipboard.readText());
      if (!d || d.otto !== 1 || typeof d.custom !== 'object') throw new Error('bad');
      settings.custom = d.custom;
      for (const k of ['glass', 'blur', 'dim', 'spectrum']) if (d[k] !== undefined) settings[k] = d[k];
      saveSettings(); renderCustom();
      toast('Настройки применены');
    } catch { toast('В буфере нет настроек Music Otto'); }
  },
  resetAll() {
    settings.custom = {};
    Object.assign(settings, { glass: false, blur: 22, dim: 50, spectrum: true });
    saveSettings(); renderCustom();
    toast('Всё сброшено');
  },
};

function renderCustom() {
  const root = $('#customRoot');
  const openSet = new Set(store.get('setOpen', ['presets']));
  root.innerHTML = '';
  for (const g of CUSTOM) {
    const box = document.createElement('div');
    box.className = `set-group coll${openSet.has(g.id) ? ' open' : ''}`;
    box.dataset.gid = g.id;
    const head = document.createElement('button');
    head.className = 'set-label toggle';
    head.innerHTML = `<span>${esc(g.title)}</span><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    head.setAttribute('aria-expanded', String(openSet.has(g.id)));
    head.onclick = () => {
      const o = box.classList.toggle('open');
      head.setAttribute('aria-expanded', String(o));
      if (o) openSet.add(g.id); else openSet.delete(g.id);
      store.set('setOpen', [...openSet]);
    };
    box.appendChild(head);
    const body = document.createElement('div');
    body.className = 'set-body';
    for (const it of g.items) {
      const row = document.createElement('div');
      row.className = 'cust-row';
      row.dataset.search = it.label.toLowerCase();
      const label = document.createElement('span');
      label.textContent = it.label;
      row.appendChild(label);

      if (it.type === 'seg' || it.type === 'swatch') {
        const wrap = document.createElement('div');
        wrap.className = it.type === 'seg' ? 'seg' : 'swatches';
        for (const [val, text] of it.options) {
          const btn = document.createElement('button');
          btn.dataset.cid = it.id; btn.dataset.val = val; btn.dataset.kind = 'btn';
          btn.title = text;
          if (it.type === 'seg') btn.textContent = text;
          else {
            btn.className = 'swatch'; btn.setAttribute('aria-label', text);
            if (val === 'accent') btn.classList.add('as-accent'); else btn.style.background = val;
          }
          btn.onclick = () => setCustom(it.id, val);
          wrap.appendChild(btn);
        }
        if (it.custom) {
          const pick = document.createElement('input');
          pick.type = 'color'; pick.className = 'swatch-pick'; pick.title = 'Свой цвет'; pick.setAttribute('aria-label', 'Свой цвет');
          const cur = cget(it.id);
          pick.value = /^#[0-9a-f]{6}$/i.test(cur) ? cur : '#ffffff';
          pick.addEventListener('input', () => setCustom(it.id, pick.value));
          wrap.appendChild(pick);
        }
        row.appendChild(wrap);
      } else if (it.type === 'range') {
        const inp = document.createElement('input');
        inp.type = 'range'; inp.min = it.min; inp.max = it.max; inp.step = it.step; inp.value = cget(it.id);
        inp.setAttribute('aria-label', it.label);
        const val = document.createElement('span');
        val.className = 'val';
        const show = () => { val.textContent = `${inp.value}${it.unit}`; setRange(inp, (inp.value - it.min) / (it.max - it.min)); };
        inp.addEventListener('input', () => {
          show();
          cs()[it.id] = Number(inp.value);
          // масштаб применяем только когда ползунок отпущен, иначе он «убегает» из-под курсора
          if (it.id !== 'scale') applyCustom();
        });
        inp.addEventListener('change', () => { store.set('settings', settings); applyCustom(); });
        show();
        row.appendChild(inp); row.appendChild(val);
      } else if (it.type === 'toggle') {
        row.innerHTML = '';
        const lab = document.createElement('label');
        lab.className = 'switch';
        lab.innerHTML = `<input type="checkbox"><span class="sw"></span><span>${esc(it.label)}</span>`;
        const cb = lab.querySelector('input');
        cb.checked = !!cget(it.id);
        cb.addEventListener('change', () => setCustom(it.id, cb.checked));
        row.appendChild(lab);
      } else if (it.type === 'custom') {
        row.className = 'cust-row full';
        row.innerHTML = '';
        it.render(row);
      } else if (it.type === 'actions') {
        const wrap = document.createElement('div');
        wrap.className = 'seg';
        for (const [key, text, payload] of it.options) {
          const btn = document.createElement('button');
          btn.textContent = text;
          btn.onclick = () => {
            if (typeof payload === 'string') { ACTIONS[payload](); return; }
            setAllCustom(it.reset ? { ...payload } : { ...cs(), ...payload });
            store.set('settings', settings);
            applyCustom();
            renderCustom();
            toast(`Пресет «${text}»`);
          };
          wrap.appendChild(btn);
        }
        row.appendChild(wrap);
      }
      body.appendChild(row);
    }
    box.appendChild(body);
    root.appendChild(box);
  }
  markCustom();
  filterSettings();
}

// Поиск по настройкам: прячет всё, что не подходит, и раскрывает совпавшие группы.
function filterSettings() {
  const q = $('#setSearch').value.trim().toLowerCase();
  document.querySelectorAll('#setScroll > .set-group, #customRoot > .set-group').forEach((g) => {
    if (!q) {
      g.classList.remove('nomatch');
      g.querySelectorAll('.cust-row').forEach((r) => r.classList.remove('nomatch'));
      g.classList.remove('searching');
      return;
    }
    if (g.dataset.gid) {
      let any = false;
      g.querySelectorAll('.cust-row').forEach((r) => {
        const m = r.dataset.search.includes(q) || g.querySelector('.set-label span').textContent.toLowerCase().includes(q);
        r.classList.toggle('nomatch', !m);
        if (m) any = true;
      });
      g.classList.toggle('nomatch', !any);
      g.classList.toggle('searching', any);
    } else {
      g.classList.toggle('nomatch', !g.textContent.toLowerCase().includes(q));
    }
  });
}

// ---------- обновления ----------
let updShown = false;
function initUpdater() {
  if (!hasOtto || !window.otto.updState) { $('#updGroup').classList.add('hidden'); return; }
  const line = $('#updLine');
  const btn = $('#updBtn');
  const render = (u) => {
    const cur = u.current ? `Версия ${u.current}` : 'Версия —';
    let text = cur;
    let sub = '';
    btn.disabled = false;
    btn.textContent = 'Проверить обновления';
    if (u.state === 'dev') { sub = 'Обновления работают в установленной программе.'; btn.disabled = true; }
    else if (u.state === 'latest') sub = 'Установлена последняя версия.';
    else if (u.state === 'checking') { sub = 'Проверяю…'; btn.disabled = true; }
    else if (u.state === 'downloading') { sub = `Скачиваю версию ${u.version}… ${u.percent}%`; btn.disabled = true; }
    else if (u.state === 'ready') { sub = `Версия ${u.version} скачана. Она установится при закрытии программы.`; btn.textContent = 'Перезапустить и обновить'; }
    else if (u.state === 'error') sub = 'Не удалось проверить обновления. Попробую позже.';
    line.innerHTML = `${esc(text)}${sub ? `<small>${esc(sub)}</small>` : ''}`;
    $('#settingsBtn').classList.toggle('has-update', u.state === 'ready');
    if (u.state === 'ready' && !updShown) { updShown = true; toast(`Готова новая версия ${u.version}. Установи в Настройках.`, 6000); }
  };
  btn.onclick = () => { if (btn.textContent.startsWith('Перезапустить')) window.otto.updInstall(); else window.otto.updCheck(); };
  window.otto.onUpdState(render);
  window.otto.updState().then(render).catch(() => {});
}

applySettings();
renderCustom();
initUpdater();
