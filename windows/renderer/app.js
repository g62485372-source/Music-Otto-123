'use strict';

const $ = (s) => document.querySelector(s);
const audio = $('#audio');
// Нужно, чтобы анализатор спектра получал звук с телефона (сервер отдаёт CORS-заголовки).
audio.crossOrigin = 'anonymous';

// ---------- состояние ----------
let conn = null;          // { base, key, host, name }
let tracks = [];
let view = [];
let queue = [];
let qi = -1;
let history = [];
let shuffle = false;
let repeat = 'off';       // off | all | one
let seeking = false;
let wantPlay = false;     // хочет ли пользователь, чтобы музыка играла
let toastTimer = null;

// состояние связи
let lost = false;
let recovering = false;
let hbTimer = null;
let hbFails = 0;
let retryTimer = null;
let autoRetry = false;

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

function artUrl(t, size) {
  return url(`/api/tracks/${t.id}/art`, `&size=${size}`);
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
    conn = { base, key, host, name: info.name || '' };
    tracks = await getJson(url('/api/tracks'), 30000);
    store.set('host', host);
    store.set('key', key);
    store.set('auto', true);
    autoRetry = false;
    clearTimeout(retryTimer);
    showPlayer();
    return true;
  } catch (e) {
    conn = null;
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
    if (!autoRetry || conn) return;
    connect($('#host').value, $('#key').value, true);
  }, 4000);
}

function showConnect(msg) {
  stopHeartbeat();
  lost = false;
  wantPlay = false;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  document.body.classList.add('paused');
  $('#player').classList.add('hidden');
  $('#connect').classList.remove('hidden');
  if (msg) setConnectMsg(msg);
}

function showPlayer() {
  $('#connect').classList.add('hidden');
  $('#player').classList.remove('hidden');
  setConnState(true);
  applyFilter();
  startHeartbeat();
}

// ---------- связь: проверка и восстановление ----------
function setConnState(ok) {
  const p = $('#connState');
  p.className = ok ? 'pill ok' : 'pill bad';
  p.querySelector('span').textContent = ok
    ? `Подключено${conn && conn.name ? ': ' + conn.name : ''}`
    : 'Нет связи, переподключаюсь…';
}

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
  if (!conn || recovering) return;
  try {
    await getJson(`${conn.base}/api/info`, 3000);
    hbFails = 0;
    if (lost) await recover();
  } catch {
    hbFails++;
    if (hbFails >= 2 && !lost) onLost();
  }
}

function onLost() {
  if (lost || !conn) return;
  lost = true;
  setConnState(false);
}

async function recover() {
  if (recovering || !conn) return;
  recovering = true;
  try {
    // Заодно проверяем, что код не изменился, и подтягиваем свежий список.
    const list = await getJson(url('/api/tracks'), 30000);
    if (list.length !== tracks.length) { tracks = list; applyFilter(); }
    lost = false;
    hbFails = 0;
    setConnState(true);
    toast('Связь восстановлена');

    const t = currentTrack();
    if (t && audio.getAttribute('src') && (audio.error || audio.readyState < 3)) {
      const pos = audio.currentTime || 0;
      const play = wantPlay;
      audio.src = url(`/api/tracks/${t.id}/stream`);
      audio.addEventListener('loadedmetadata', () => {
        try { audio.currentTime = pos; } catch { /* ignore */ }
        if (play) audio.play().catch(() => {});
      }, { once: true });
    }
  } catch (e) {
    if (e.message === 'bad-key') {
      conn = null;
      showConnect('Код на телефоне изменился. Введи новый код.');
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
    if (lost) heartbeat();
  }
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
  list.innerHTML = view.map((t, i) => `
    <div class="row${cur && cur.id === t.id ? ' playing' : ''}" data-i="${i}" data-id="${t.id}">
      <span class="n">${i + 1}</span>
      <span class="eq"><b></b><b></b><b></b></span>
      <div class="thumb" style="--h:${(t.id * 47) % 360}"><div class="art-ph">♪</div><img loading="lazy" src="${esc(artUrl(t, 96))}" alt=""></div>
      <div style="min-width:0"><div class="rt">${esc(t.title)}</div><div class="ra">${esc(t.artist)}</div></div>
      <span class="album">${esc(t.album)}</span>
      <span class="dur">${fmt(t.duration / 1000)}</span>
    </div>`).join('');
  $('#empty').classList.toggle('hidden', view.length > 0);
  $('#count').textContent = tracks.length === view.length
    ? `${tracks.length} песен`
    : `${view.length} из ${tracks.length}`;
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
  wantPlay = true;
  audio.play().catch(() => { /* ошибку обработает событие error */ });
  updateNowPlaying(t);
  markPlaying();
  store.set('lastId', t.id);
}

function setArt(imgEl, src) {
  imgEl.style.display = '';
  imgEl.onerror = () => { imgEl.style.display = 'none'; };
  imgEl.src = src;
}

function updateNextUp() {
  const el = $('#nextUp');
  if (!queue.length || qi < 0) { el.textContent = ''; return; }
  if (shuffle) { el.textContent = 'Далее: случайный трек'; return; }
  const n = queue[qi + 1] || (repeat === 'all' ? queue[0] : null);
  el.textContent = n ? `Далее: ${n.title}${n.artist ? ' — ' + n.artist : ''}` : 'Это последний трек в очереди';
}

function updateNowPlaying(t) {
  $('#kicker').textContent = 'Сейчас играет';
  $('#sideTitle').textContent = t.title;
  $('#sideArtist').textContent = t.artist;
  $('#sideAlbum').textContent = t.album ? `· ${t.album}` : '';
  setArt($('#sideCover'), artUrl(t, 512));
  updateNextUp();
  document.title = `${t.title} — Music Otto`;

  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: t.album,
      artwork: [{ src: artUrl(t, 512), sizes: '512x512', type: 'image/jpeg' }],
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
  if (auto) { wantPlay = false; audio.pause(); } // конец очереди
}

function prev() {
  if (!queue.length) return;
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  if (shuffle && history.length) { playIndex(history.pop(), false); return; }
  if (qi > 0) playIndex(qi - 1, false);
  else audio.currentTime = 0;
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
  if (!audio.getAttribute('src') || lost || !conn) return;
  try {
    await getJson(`${conn.base}/api/info`, 3000);
    toast('Не удалось воспроизвести этот трек');
  } catch {
    hbFails = 2;
    onLost();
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
$('#key').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#connectBtn').click(); });
$('#host').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#key').focus(); });
for (const id of ['#host', '#key']) {
  $(id).addEventListener('input', () => { autoRetry = false; clearTimeout(retryTimer); });
}

(function init() {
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
  // Если уже подключались — входим сами и, пока телефон недоступен, пробуем снова и снова.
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
const BARS = 64;
const level = new Float32Array(BARS);
let actx = null;
let analyser = null;
let freq = null;
let barGrad = null;

function initAudioGraph() {
  if (actx) return;
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    const src = actx.createMediaElementSource(audio);
    analyser = actx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.78;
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
  barGrad = gfx.createLinearGradient(0, cv.height, 0, 0);
  barGrad.addColorStop(0, 'rgba(255,255,255,.55)');
  barGrad.addColorStop(1, 'rgba(255,255,255,.04)');
}
window.addEventListener('resize', resizeSpectrum);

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

  const maxBin = Math.floor((freq ? freq.length : 256) * 0.72);
  const gap = 5 * d;
  const margin = 24 * d;
  const barW = Math.max(1, (w - margin * 2 - gap * (BARS - 1)) / BARS);

  gfx.fillStyle = barGrad;
  for (let i = 0; i < BARS; i++) {
    let target = 0.03;
    if (live) {
      // логарифмическое распределение: больше баров на низких частотах
      const lo = Math.floor(Math.pow(i / BARS, 1.7) * maxBin) + 1;
      const hi = Math.max(lo + 1, Math.floor(Math.pow((i + 1) / BARS, 1.7) * maxBin) + 1);
      let m = 0;
      for (let b = lo; b < hi; b++) if (freq[b] > m) m = freq[b];
      target = Math.max(0.03, (m / 255) * (0.85 + i / BARS * 0.5));
    }
    level[i] += (target - level[i]) * (target > level[i] ? 0.55 : 0.12);
    const bh = Math.min(h * 0.8, Math.pow(level[i], 1.15) * h * 0.74 + 4 * d);
    gfx.fillRect(margin + i * (barW + gap), h - bh, barW, bh);
  }
}
requestAnimationFrame(drawSpectrum);

// ---------- настройки: темы, стекло ----------
const DEFAULT_SETTINGS = { theme: 'spectrum', glass: false, blur: 22, dim: 50, spectrum: true };
let settings = { ...DEFAULT_SETTINGS, ...store.get('settings', {}) };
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
  setRange($('#optBlur'), (settings.blur - 4) / 36);
  setRange($('#optDim'), settings.dim / 85);
}

function saveSettings() {
  store.set('settings', settings);
  applySettings();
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
}
$('#settingsBtn').onclick = () => toggleSettings();
$('#settingsClose').onclick = () => toggleSettings(false);
document.addEventListener('mousedown', (e) => {
  if (!panel.classList.contains('hidden') && !e.target.closest('#settings, #settingsBtn')) toggleSettings(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleSettings(false); });

// Не крутим видео, пока окно свёрнуто.
document.addEventListener('visibilitychange', () => {
  if (!bgVideo.getAttribute('src')) return;
  if (document.hidden) bgVideo.pause(); else bgVideo.play().catch(() => {});
});

applySettings();
