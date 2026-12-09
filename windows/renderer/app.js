'use strict';

const $ = (s) => document.querySelector(s);
const audio = $('#audio');

// ---------- состояние ----------
let conn = null;          // { base, key, host }
let tracks = [];          // все треки с телефона
let view = [];            // отфильтрованный список (то, что видно)
let queue = [];           // очередь воспроизведения (копия view в момент клика)
let qi = -1;              // индекс текущего трека в очереди
let history = [];         // история для «назад» при перемешивании
let shuffle = false;
let repeat = 'off';       // off | all | one
let seeking = false;
let toastTimer = null;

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

async function getJson(u, timeoutMs = 8000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(u, { signal: ctl.signal });
    if (r.status === 401) throw new Error('bad-key');
    if (!r.ok) throw new Error('http-' + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---------- подключение ----------
function parseHost(input) {
  let h = input.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!h) return null;
  if (!h.includes(':')) h += ':8765';
  return h;
}

async function connect(hostInput, key) {
  const host = parseHost(hostInput);
  const msg = $('#connectMsg');
  msg.className = 'msg';
  if (!host) { msg.textContent = 'Введи адрес телефона'; return false; }
  if (!/^\d{6}$/.test(key)) { msg.textContent = 'Код — 6 цифр с экрана телефона'; return false; }

  $('#connectBtn').disabled = true;
  msg.className = 'msg ok';
  msg.textContent = 'Подключаюсь…';
  try {
    const base = `http://${host}`;
    const info = await getJson(`${base}/api/info`, 5000);
    if (info.app !== 'music-otto') throw new Error('not-otto');
    conn = { base, key, host };
    const list = await getJson(url('/api/tracks'), 30000);
    tracks = list;
    store.set('host', host);
    store.set('key', key);
    showPlayer();
    return true;
  } catch (e) {
    conn = null;
    msg.className = 'msg';
    msg.textContent =
      e.message === 'bad-key' ? 'Неверный код' :
      e.message === 'not-otto' ? 'По этому адресу не Music Otto' :
      'Не удалось подключиться. Проверь, что сервер запущен на телефоне и обе сети совпадают.';
    return false;
  } finally {
    $('#connectBtn').disabled = false;
  }
}

function showConnect() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  $('#player').classList.add('hidden');
  $('#connect').classList.remove('hidden');
}

function showPlayer() {
  $('#connect').classList.add('hidden');
  $('#player').classList.remove('hidden');
  applyFilter();
}

// ---------- список ----------
function applyFilter() {
  const q = $('#search').value.trim().toLowerCase();
  view = q
    ? tracks.filter((t) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q))
    : tracks.slice();
  renderList();
}

function renderList() {
  const list = $('#list');
  const cur = currentTrack();
  const html = view.map((t, i) => `
    <div class="row${cur && cur.id === t.id ? ' playing' : ''}" data-i="${i}" data-id="${t.id}">
      <span class="n">${i + 1}</span>
      <div><div class="title">${esc(t.title)}</div><div class="artist">${esc(t.artist)}</div></div>
      <span class="album">${esc(t.album)}</span>
      <span class="dur">${fmt(t.duration / 1000)}</span>
    </div>`).join('');
  list.innerHTML = html;
  $('#empty').classList.toggle('hidden', view.length > 0);
  $('#count').textContent = tracks.length === view.length
    ? `${tracks.length} песен`
    : `${view.length} из ${tracks.length}`;
}

function markPlaying() {
  const cur = currentTrack();
  document.querySelectorAll('.row.playing').forEach((el) => el.classList.remove('playing'));
  if (!cur) return;
  const el = document.querySelector(`.row[data-id="${cur.id}"]`);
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
  if (pushHistory && qi >= 0) history.push(qi);
  if (history.length > 500) history.shift();
  qi = i;
  const t = queue[qi];
  audio.src = url(`/api/tracks/${t.id}/stream`);
  audio.play().catch(() => { /* ошибка придёт в событии error */ });
  updateNowPlaying(t);
  markPlaying();
  store.set('lastId', t.id);
}

function updateNowPlaying(t) {
  $('#nowTitle').textContent = t.title;
  $('#nowArtist').textContent = [t.artist, t.album].filter(Boolean).join(' — ');
  const cover = $('#cover');
  cover.onerror = () => { cover.removeAttribute('src'); };
  cover.src = url(`/api/tracks/${t.id}/art`);
  document.title = `${t.title} — Music Otto`;

  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: t.album,
      artwork: [{ src: url(`/api/tracks/${t.id}/art`), sizes: '512x512', type: 'image/jpeg' }],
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
  if (queue.length <= 1) return 0;
  let n;
  do { n = Math.floor(Math.random() * queue.length); } while (n === qi);
  return n;
}

function next(auto = false) {
  if (!queue.length) return;
  if (auto && repeat === 'one') { audio.currentTime = 0; audio.play(); return; }
  if (shuffle) { playIndex(randomIndex()); return; }
  if (qi + 1 < queue.length) { playIndex(qi + 1); return; }
  if (repeat === 'all') { playIndex(0); return; }
  if (auto) { audio.pause(); setPlayIcon(false); } // конец очереди
}

function prev() {
  if (!queue.length) return;
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  if (shuffle && history.length) { playIndex(history.pop(), false); return; }
  if (qi > 0) playIndex(qi - 1, false);
  else audio.currentTime = 0;
}

function togglePlay() {
  if (!audio.src) {
    if (view.length) playFromList(0);
    return;
  }
  if (audio.paused) audio.play().catch(() => {}); else audio.pause();
}

function setPlayIcon(playing) {
  $('#playBtn').textContent = playing ? '⏸' : '▶';
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}

// ---------- события аудио ----------
audio.addEventListener('play', () => setPlayIcon(true));
audio.addEventListener('pause', () => setPlayIcon(false));
audio.addEventListener('ended', () => next(true));
audio.addEventListener('timeupdate', () => {
  $('#cur').textContent = fmt(audio.currentTime);
  if (!seeking && isFinite(audio.duration) && audio.duration > 0) {
    $('#seekBar').value = Math.round((audio.currentTime / audio.duration) * 1000);
  }
});
audio.addEventListener('durationchange', () => { $('#dur').textContent = fmt(audio.duration); });
audio.addEventListener('error', () => {
  if (!audio.src) return;
  toast('Не удалось воспроизвести трек. Проверь, что телефон в сети и сервер запущен.');
});

// ---------- элементы управления ----------
$('#playBtn').onclick = togglePlay;
$('#nextBtn').onclick = () => next(false);
$('#prevBtn').onclick = prev;

$('#shuffleBtn').onclick = () => {
  shuffle = !shuffle;
  $('#shuffleBtn').classList.toggle('on', shuffle);
  store.set('shuffle', shuffle);
};

$('#repeatBtn').onclick = () => {
  repeat = repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off';
  applyRepeatUi();
  store.set('repeat', repeat);
};

function applyRepeatUi() {
  const b = $('#repeatBtn');
  b.classList.toggle('on', repeat !== 'off');
  b.textContent = repeat === 'one' ? '🔂' : '⟳';
  b.title = repeat === 'off' ? 'Повтор: выкл' : repeat === 'all' ? 'Повтор: все' : 'Повтор: один трек';
}

const seekBar = $('#seekBar');
seekBar.addEventListener('input', () => {
  seeking = true;
  if (isFinite(audio.duration)) $('#cur').textContent = fmt((seekBar.value / 1000) * audio.duration);
});
seekBar.addEventListener('change', () => {
  if (isFinite(audio.duration)) audio.currentTime = (seekBar.value / 1000) * audio.duration;
  seeking = false;
});

$('#volume').addEventListener('input', (e) => {
  audio.volume = e.target.value / 100;
  store.set('volume', Number(e.target.value));
});

$('#list').addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (row && e.detail === 1) playFromList(Number(row.dataset.i));
});

let searchTimer = null;
$('#search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { applyFilter(); scrollToPlaying(); }, 120);
});

$('#refreshBtn').onclick = async () => {
  if (!conn) return;
  try {
    tracks = await getJson(url('/api/tracks', '&refresh=1'), 30000);
    applyFilter();
    toast(`Список обновлён: ${tracks.length} песен`);
  } catch {
    toast('Не удалось обновить список');
  }
};

$('#disconnectBtn').onclick = () => {
  conn = null; tracks = []; view = []; queue = []; qi = -1;
  showConnect();
};

// Горячие клавиши (не мешаем вводу в поле поиска)
document.addEventListener('keydown', (e) => {
  const typing = e.target.tagName === 'INPUT' && e.target.type !== 'range';
  if (typing) return;
  if ($('#player').classList.contains('hidden')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.code === 'ArrowRight') audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5);
  else if (e.code === 'ArrowLeft') audio.currentTime = Math.max(0, audio.currentTime - 5);
});

// Медиа-клавиши и системный оверлей Windows
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => audio.play());
  ms.setActionHandler('pause', () => audio.pause());
  ms.setActionHandler('previoustrack', prev);
  ms.setActionHandler('nexttrack', () => next(false));
  ms.setActionHandler('seekto', (d) => { if (d.seekTime != null) audio.currentTime = d.seekTime; });
}

// ---------- поиск телефонов ----------
const phones = new Map(); // name -> {name, host, port}

function renderPhones() {
  const box = $('#phones');
  if (!phones.size) { box.innerHTML = '<span class="muted">Пока не найдено. Запусти сервер на телефоне или введи адрес вручную.</span>'; return; }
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
  window.otto.onPhoneUp((p) => { phones.set(p.name, p); renderPhones(); });
  window.otto.onPhoneDown((p) => { phones.delete(p.name); renderPhones(); });
}
setTimeout(() => { if (!phones.size) renderPhones(); }, 3000);

// ---------- старт ----------
$('#connectBtn').onclick = () => connect($('#host').value, $('#key').value);
$('#key').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#connectBtn').click(); });
$('#host').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#key').focus(); });

(function init() {
  const vol = store.get('volume', 80);
  $('#volume').value = vol;
  audio.volume = vol / 100;
  shuffle = store.get('shuffle', false);
  $('#shuffleBtn').classList.toggle('on', shuffle);
  repeat = store.get('repeat', 'off');
  applyRepeatUi();

  const host = store.get('host', '');
  const key = store.get('key', '');
  $('#host').value = host;
  $('#key').value = key;
  // Автоматически входим, если уже подключались раньше.
  if (host && key) connect(host, key);
})();
