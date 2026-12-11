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
let lib = { autoSync: false, tracks: {} };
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
  const run = () => window.otto.saveLibrary({ v: 1, autoSync: lib.autoSync, tracks: lib.tracks });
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
  audio.play().catch(() => { /* ошибку обработает событие error */ });
  updateNowPlaying(t);
  markPlaying();
  store.set('lastKey', t.key);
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
  document.title = `${t.title} — Music Otto`;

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

function next(auto = false) {
  if (!queue.length) return;
  if (auto && repeat === 'one') { audio.currentTime = 0; audio.play(); return; }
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
    cur.local = res.file; cur.art = res.art || null; cur.fail = 0;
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
      if (r.data && r.data.tracks) lib = { autoSync: !!r.data.autoSync, tracks: r.data.tracks };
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
let actx = null;
let analyser = null;
let freq = null;
let barGrad = null;
let accentRgb = '255,255,255';

// Параметры спектра задаются в настройках (см. CUSTOM ниже).
const spec = { style: 'bars', bars: 64, gain: 1, smooth: 0.78 };

function initAudioGraph() {
  if (actx) return;
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    const src = actx.createMediaElementSource(audio);
    analyser = actx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = spec.smooth;
    src.connect(analyser);
    analyser.connect(actx.destination);
    freq = new Uint8Array(analyser.frequencyBinCount);
  } catch {
    actx = null;
    analyser = null;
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
  buildGradient();
}
window.addEventListener('resize', resizeSpectrum);

function buildGradient() {
  barGrad = gfx.createLinearGradient(0, cv.height, 0, 0);
  barGrad.addColorStop(0, `rgba(${accentRgb},.55)`);
  barGrad.addColorStop(1, `rgba(${accentRgb},.04)`);
}

// Значение 0..1 для доли спектра frac (0 — басы, 1 — верха).
function bandValue(frac, maxBin) {
  const n = freq.length;
  const lo = Math.floor(Math.pow(frac, 1.7) * maxBin) + 1;
  const hi = Math.max(lo + 1, Math.floor(Math.pow(Math.min(1, frac + 1 / spec.bars), 1.7) * maxBin) + 1);
  let m = 0;
  for (let b = lo; b < hi && b < n; b++) if (freq[b] > m) m = freq[b];
  return m / 255;
}

function drawSpectrum() {
  requestAnimationFrame(drawSpectrum);
  if (document.hidden || $('#player').classList.contains('hidden')) return;
  if (document.body.classList.contains('no-spectrum')) return;
  if (!barGrad || cv.width < 2) resizeSpectrum();

  const d = window.devicePixelRatio || 1;
  const w = cv.width;
  const h = cv.height;
  gfx.clearRect(0, 0, w, h);

  const playing = !audio.paused && !audio.ended;
  const live = !!analyser && playing;
  if (live) analyser.getByteFrequencyData(freq);

  const N = spec.bars;
  const maxBin = Math.floor((freq ? freq.length : 256) * 0.72);
  const margin = 24 * d;
  const gap = Math.max(1, (N > 90 ? 3 : 5) * d);
  const barW = Math.max(1, (w - margin * 2 - gap * (N - 1)) / N);
  const tops = [];

  for (let i = 0; i < N; i++) {
    let target = 0.03;
    if (live) {
      // зеркальный вид: басы в центре, верха по краям
      const frac = spec.style === 'mirror' ? Math.abs((2 * i) / (N - 1) - 1) : i / N;
      target = Math.max(0.03, bandValue(frac, maxBin) * (0.85 + frac * 0.5) * spec.gain);
    }
    level[i] += (target - level[i]) * (target > level[i] ? 0.55 : 0.12);
    const bh = Math.min(h * 0.8, Math.pow(level[i], 1.15) * h * 0.74 + 4 * d);
    tops.push(bh);
  }

  gfx.fillStyle = barGrad;
  gfx.strokeStyle = `rgba(${accentRgb},.8)`;
  if (spec.style === 'line') {
    gfx.beginPath();
    gfx.moveTo(margin, h);
    for (let i = 0; i < N; i++) {
      const x = margin + i * (barW + gap) + barW / 2;
      const y = h - tops[i];
      if (i === 0) gfx.lineTo(x, y);
      else {
        const px = margin + (i - 1) * (barW + gap) + barW / 2;
        gfx.quadraticCurveTo(px, h - tops[i - 1], (px + x) / 2, (h - tops[i - 1] + y) / 2);
      }
    }
    gfx.lineTo(w - margin, h);
    gfx.closePath();
    gfx.fill();
    gfx.lineWidth = 2 * d;
    gfx.stroke();
  } else if (spec.style === 'dots') {
    const r = Math.max(1.5 * d, Math.min(barW / 2, 6 * d));
    const step = r * 2 + 3 * d;
    for (let i = 0; i < N; i++) {
      const x = margin + i * (barW + gap) + barW / 2;
      const cnt = Math.max(1, Math.floor(tops[i] / step));
      for (let k = 0; k < cnt; k++) {
        gfx.globalAlpha = 0.25 + 0.6 * (1 - k / Math.max(cnt, 6));
        gfx.beginPath();
        gfx.arc(x, h - r - k * step, r, 0, Math.PI * 2);
        gfx.fillStyle = `rgb(${accentRgb})`;
        gfx.fill();
      }
    }
    gfx.globalAlpha = 1;
  } else {
    for (let i = 0; i < N; i++) gfx.fillRect(margin + i * (barW + gap), h - tops[i], barW, tops[i]);
  }
}
requestAnimationFrame(drawSpectrum);

// ---------- настройки: темы, стекло ----------
const DEFAULT_SETTINGS = { theme: 'spectrum', glass: false, blur: 22, dim: 50, spectrum: true, custom: {} };
let settings = { ...DEFAULT_SETTINGS, ...store.get('settings', {}) };
if (!settings.custom || typeof settings.custom !== 'object') settings.custom = {};
if (settings.theme !== 'spectrum' && settings.theme !== 'drawing') settings.theme = 'spectrum';
const bgVideo = $('#bgVideo');

function applySettings() {
  const b = document.body;
  b.classList.toggle('theme-spectrum', settings.theme === 'spectrum');
  b.classList.toggle('theme-drawing', settings.theme === 'drawing');
  b.classList.toggle('glass', !!settings.glass);
  b.classList.toggle('no-spectrum', !settings.spectrum);
  b.style.setProperty('--glass-blur', `${settings.blur}px`);
  b.style.setProperty('--dim', String(settings.dim / 100));

  // Видео запускаем только в теме «Рисунок», иначе освобождаем ресурсы.
  if (settings.theme === 'drawing') {
    if (!bgVideo.getAttribute('src')) bgVideo.src = 'themes/drawing.webm';
    bgVideo.play().catch(() => {});
  } else if (bgVideo.getAttribute('src')) {
    bgVideo.pause();
    bgVideo.removeAttribute('src');
    bgVideo.load();
  }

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
renderCustom();
initUpdater();
}

document.querySelectorAll('.theme-card').forEach((c) => {
  c.addEventListener('click', () => { settings.theme = c.dataset.theme; saveSettings(); });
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
  if (show) updateLibUi();
}
$('#settingsBtn').onclick = () => toggleSettings();
$('#settingsClose').onclick = () => toggleSettings(false);
document.addEventListener('mousedown', (e) => {
  if (!panel.classList.contains('hidden') && !e.target.closest('#settings, #settingsBtn')) toggleSettings(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { toggleSettings(false); closeMenu(); closeHidden(); } });

// Не крутим видео, пока окно свёрнуто.
document.addEventListener('visibilitychange', () => {
  if (!bgVideo.getAttribute('src')) return;
  if (document.hidden) bgVideo.pause(); else bgVideo.play().catch(() => {});
});

// ---------- кастомизация ----------
// Чтобы добавить новую настройку, достаточно дописать строку в CUSTOM и обработать её в applyCustom().
// type: seg (кнопки выбора) | swatch (цвета) | range (ползунок) | toggle (переключатель)
const CUSTOM = [
  { title: 'Внешний вид', items: [
    { id: 'accent', type: 'swatch', label: 'Акцент', def: '#ffffff',
      options: [['#ffffff', 'Белый'], ['#cfcfcf', 'Серебро'], ['#ffd166', 'Янтарь'], ['#7ee0ff', 'Лёд'], ['#b7f5a6', 'Мята'], ['#ffadc7', 'Роза']] },
    { id: 'scale', type: 'range', label: 'Размер', min: 80, max: 130, step: 5, def: 100, unit: '%' },
    { id: 'cover', type: 'seg', label: 'Обложка', def: 'square', options: [['square', 'Квадрат'], ['round', 'Круг'], ['hidden', 'Нет']] },
    { id: 'listSide', type: 'seg', label: 'Список', def: 'right', options: [['right', 'Справа'], ['left', 'Слева']] },
    { id: 'density', type: 'seg', label: 'Плотность', def: 'normal', options: [['compact', 'Плотно'], ['normal', 'Обычно'], ['roomy', 'Свободно']] },
  ] },
  { title: 'Спектр', items: [
    { id: 'specStyle', type: 'seg', label: 'Вид', def: 'bars', options: [['bars', 'Столбики'], ['mirror', 'Зеркало'], ['line', 'Волна'], ['dots', 'Точки']] },
    { id: 'specBars', type: 'range', label: 'Количество', min: 24, max: 128, step: 8, def: 64, unit: '' },
    { id: 'specGain', type: 'range', label: 'Чувствительность', min: 50, max: 200, step: 10, def: 100, unit: '%' },
    { id: 'specSmooth', type: 'range', label: 'Плавность', min: 0, max: 95, step: 5, def: 78, unit: '%' },
  ] },
  { title: 'Поведение', items: [
    { id: 'autoUpdate', type: 'toggle', label: 'Скачивать обновления сами', def: true },
  ] },
];

function cget(id) {
  const v = settings.custom[id];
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
function applyCustom() {
  const b = document.body;
  const accent = cget('accent');
  accentRgb = hexToRgb(accent);
  b.style.setProperty('--accent', accent);
  b.style.setProperty('--accent-rgb', accentRgb);
  if (barGrad) buildGradient();

  const scale = cget('scale') / 100;
  if (hasOtto && window.otto.setZoom) window.otto.setZoom(scale);
  else document.documentElement.style.zoom = String(scale);

  const cover = cget('cover');
  b.classList.toggle('cover-round', cover === 'round');
  b.classList.toggle('cover-hidden', cover === 'hidden');
  b.classList.toggle('list-left', cget('listSide') === 'left');
  b.style.setProperty('--row-py', { compact: '3px', normal: '6px', roomy: '11px' }[cget('density')] || '6px');

  spec.style = cget('specStyle');
  spec.bars = Math.max(8, Math.min(MAX_BARS, cget('specBars')));
  spec.gain = cget('specGain') / 100;
  spec.smooth = cget('specSmooth') / 100;
  if (analyser) analyser.smoothingTimeConstant = spec.smooth;

  const auto = !!cget('autoUpdate');
  if (hasOtto && window.otto.updSetAuto && auto !== lastAuto) { lastAuto = auto; window.otto.updSetAuto(auto); }
}

function setCustom(id, value) {
  settings.custom[id] = value;
  store.set('settings', settings);
  applyCustom();
  markCustom();
}

function markCustom() {
  document.querySelectorAll('#customRoot [data-cid]').forEach((el) => {
    const v = String(cget(el.dataset.cid));
    if (el.dataset.kind === 'btn') el.setAttribute('aria-pressed', String(el.dataset.val === v));
  });
}

function renderCustom() {
  const root = $('#customRoot');
  root.innerHTML = '';
  for (const g of CUSTOM) {
    const box = document.createElement('div');
    box.className = 'set-group';
    box.innerHTML = `<div class="set-label">${esc(g.title)}</div>`;
    for (const it of g.items) {
      const row = document.createElement('div');
      row.className = 'cust-row';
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
          else { btn.className = 'swatch'; btn.style.background = val; btn.setAttribute('aria-label', text); }
          btn.onclick = () => setCustom(it.id, val);
          wrap.appendChild(btn);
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
          settings.custom[it.id] = Number(inp.value);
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
      }
      box.appendChild(row);
    }
    root.appendChild(box);
  }
  const reset = document.createElement('div');
  reset.className = 'set-group';
  reset.innerHTML = '<button class="ghost wide" id="custReset">Сбросить внешний вид</button>';
  root.appendChild(reset);
  $('#custReset').onclick = () => { settings.custom = {}; store.set('settings', settings); applyCustom(); renderCustom(); };
  markCustom();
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
