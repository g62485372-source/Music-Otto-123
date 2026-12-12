const { app, BrowserWindow, Menu, protocol, ipcMain, dialog, shell, globalShortcut, screen, Tray, nativeImage, net, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { Readable } = require('stream');

// Локальные файлы (скачанная музыка и обложки) отдаём через свою схему:
// так работают перемотка (Range) и CORS, а значит и анализатор спектра.
protocol.registerSchemesAsPrivileged([
  { scheme: 'ottofile', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

// Чтобы работали медиа-клавиши клавиатуры (play/pause/next/prev).
app.commandLine.appendSwitch('enable-features', 'HardwareMediaKeyHandling,MediaSessionService');
// Разрешаем автоплей следующего трека без клика.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win = null;
let tray = null, trayEnabled = true, quitting = false;
const trayState = { playing: false, title: '' };
function showWin() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
const trayCmd = (c) => { if (win && !win.isDestroyed()) win.webContents.send('tray:cmd', c); };
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Открыть Music Otto', click: showWin },
    { type: 'separator' },
    { label: trayState.playing ? 'Пауза' : 'Играть', click: () => trayCmd('toggle') },
    { label: 'Следующая', click: () => trayCmd('next') },
    { label: 'Предыдущая', click: () => trayCmd('prev') },
    { type: 'separator' },
    { label: 'Выход', click: () => { quitting = true; app.quit(); } },
  ]);
}
function refreshTray() {
  if (!tray) return;
  tray.setToolTip(trayState.title ? `${trayState.title}` : 'Music Otto');
  tray.setContextMenu(trayMenu());
}
function applyTray(on) {
  trayEnabled = !!on;
  if (trayEnabled && !tray) {
    try {
      tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'tray.png')).resize({ width: 32, height: 32 }));
      tray.on('click', () => { if (win && win.isVisible() && win.isFocused()) win.hide(); else showWin(); });
      refreshTray();
    } catch (e) { tray = null; }
  } else if (!trayEnabled && tray) {
    tray.destroy(); tray = null;
    if (win && !win.isDestroyed() && !win.isVisible()) showWin();
  }
}
app.on('before-quit', () => { quitting = true; });
let libDir = '';        // папка с музыкой на ПК
let coversDir = '';
let bgDir = '';
let allowedDirs = [];   // текущая и прежние папки музыки
const downloads = new Map(); // key -> { req, cancelled }

let bonjour = null;
let browser = null;

function ipv4Of(service) {
  const list = service.addresses || [];
  return list.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || null;
}

function startDiscovery() {
  try {
    const { Bonjour } = require('bonjour-service');
    bonjour = new Bonjour();
    browser = bonjour.find({ type: 'musicotto' });
    browser.on('up', (s) => {
      const host = ipv4Of(s);
      if (host && win && !win.isDestroyed()) {
        win.webContents.send('phone-up', { name: s.name, host, port: s.port });
      }
    });
    browser.on('down', (s) => {
      if (win && !win.isDestroyed()) win.webContents.send('phone-down', { name: s.name });
    });
  } catch (e) {
    // Автопоиск не обязателен: можно ввести адрес вручную.
    console.error('discovery failed', e);
  }
}

// ---------- автообновление ----------
// Новая версия скачивается сама в фоне и ставится при закрытии приложения.
let updater = null;
let updTimer = null;
const upd = { state: 'idle', version: '', percent: 0, error: '' };

function sendUpd(patch) {
  Object.assign(upd, patch);
  if (win && !win.isDestroyed()) win.webContents.send('upd:state', { ...upd, current: app.getVersion() });
}

function setupUpdater() {
  if (!app.isPackaged) { sendUpd({ state: 'dev' }); return; }
  try { ({ autoUpdater: updater } = require('electron-updater')); } catch (e) { sendUpd({ state: 'dev' }); return; }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => sendUpd({ state: 'checking', error: '' }));
  updater.on('update-available', (i) => sendUpd({ state: 'downloading', version: i.version, percent: 0 }));
  updater.on('update-not-available', () => sendUpd({ state: 'latest' }));
  updater.on('download-progress', (p) => sendUpd({ state: 'downloading', percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', (i) => sendUpd({ state: 'ready', version: i.version, percent: 100 }));
  updater.on('error', (e) => sendUpd({ state: 'error', error: String((e && e.message) || e).slice(0, 160) }));
  setTimeout(checkUpdates, 8000);
  updTimer = setInterval(checkUpdates, 6 * 60 * 60 * 1000);
}

function checkUpdates() {
  if (!updater || ['checking', 'downloading', 'ready'].includes(upd.state)) return;
  updater.checkForUpdates().catch(() => { /* ошибку покажет событие error */ });
}

ipcMain.handle('upd:state', () => ({ ...upd, current: app.getVersion() }));
ipcMain.handle('upd:check', () => { checkUpdates(); return true; });
ipcMain.handle('upd:install', () => { if (updater && upd.state === 'ready') updater.quitAndInstall(true, true); return true; });
ipcMain.handle('upd:setAuto', (_e, on) => { if (updater) updater.autoDownload = !!on; return true; });

let winMode = 'window';
let winFrameless = false;
const WIN_MODES = ['window', 'borderless', 'fullscreen', 'mini'];

function saveWinCfg(patch) {
  try { writeJsonAtomic(configFile(), { ...readJson(configFile(), {}), ...patch }); } catch { /* ignore */ }
}
function boundsVisible(b) {
  try {
    return b && b.width > 300 && b.height > 300 && screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return b.x < a.x + a.width - 40 && b.x + b.width > a.x + 40 && b.y < a.y + a.height - 40 && b.y + b.height > a.y;
    });
  } catch { return false; }
}

function createWindow() {
  const cfg = readJson(configFile(), {});
  winMode = WIN_MODES.includes(cfg.windowMode) ? cfg.windowMode : 'window';
  winFrameless = winMode === 'borderless' || winMode === 'mini' || cfg.frameless === true;
  if (winMode === 'fullscreen') winFrameless = cfg.frameless === true;
  const mini = winMode === 'mini';
  const opts = {
    width: mini ? 480 : 1100,
    height: mini ? 660 : 720,
    minWidth: mini ? 360 : 720,
    minHeight: mini ? 420 : 480,
    backgroundColor: '#121218',
    title: 'Music Otto',
    autoHideMenuBar: true,
    frame: !winFrameless,
    alwaysOnTop: mini,
    fullscreen: winMode === 'fullscreen',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  };
  const b = cfg.bounds;
  if (!mini && cfg.rememberWindow !== false && boundsVisible(b)) Object.assign(opts, { x: b.x, y: b.y, width: b.width, height: b.height });
  win = new BrowserWindow(opts);
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.once('did-finish-load', () => { startDiscovery(); setupUpdater(); });
  win.on('close', (e) => {
    try {
      if (!(winMode === 'mini' || win.isFullScreen() || win.isMaximized() || win.isMinimized())) saveWinCfg({ bounds: win.getBounds() });
    } catch { /* ignore */ }
    if (trayEnabled && tray && !quitting) { e.preventDefault(); win.hide(); }
  });
  win.on('leave-full-screen', () => {
    if (winMode !== 'fullscreen' || !win || win.isDestroyed()) return;
    winMode = winFrameless ? 'borderless' : 'window';
    saveWinCfg({ windowMode: winMode });
    win.webContents.send('win:state', { mode: winMode, frameless: winFrameless });
  });
}

// ---------- библиотека на ПК ----------
const dataFile = () => path.join(app.getPath('userData'), 'library.json');
const configFile = () => path.join(app.getPath('userData'), 'config.json');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

function initDirs() {
  const cfg = readJson(configFile(), {});
  libDir = cfg.dir || path.join(app.getPath('music'), 'Music Otto');
  allowedDirs = Array.from(new Set([...(cfg.dirs || []), libDir]));
  coversDir = path.join(app.getPath('userData'), 'covers');
  bgDir = path.join(app.getPath('userData'), 'backgrounds');
  fs.mkdirSync(bgDir, { recursive: true });
  fs.mkdirSync(libDir, { recursive: true });
  fs.mkdirSync(coversDir, { recursive: true });
}

function inside(root, file) {
  const rel = path.relative(root, file);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function allowed(file) {
  return typeof file === 'string' && (allowedDirs.some((d) => inside(d, file)) || inside(coversDir, file) || inside(bgDir, file));
}

const MIME_EXT = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a',
  'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/ogg': 'ogg', 'application/ogg': 'ogg', 'audio/opus': 'opus',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/aac': 'aac', 'audio/x-ms-wma': 'wma', 'audio/amr': 'amr',
  'audio/3gpp': '3gp', 'audio/webm': 'webm',
};
const EXT_MIME = {
  png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', mp4: 'video/mp4', mkv: 'video/x-matroska', mov: 'video/quicktime',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav',
  aac: 'audio/aac', wma: 'audio/x-ms-wma', amr: 'audio/amr', '3gp': 'audio/3gpp', webm: 'video/webm', jpg: 'image/jpeg',
};

function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 120);
}

function uniquePath(dir, base, ext) {
  let p = path.join(dir, `${base}.${ext}`);
  for (let n = 2; fs.existsSync(p); n++) p = path.join(dir, `${base} (${n}).${ext}`);
  return p;
}

function getTo(url, file, onProgress, key) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('http-' + res.statusCode)); return; }
      const total = Number(res.headers['content-length']) || 0;
      let got = 0;
      const out = fs.createWriteStream(file);
      res.on('data', (c) => { got += c.length; onProgress && onProgress(got, total); });
      res.pipe(out);
      out.on('finish', () => resolve({ type: String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase(), size: got, total }));
      out.on('error', reject);
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('aborted')));
    });
    req.setTimeout(20000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (key) downloads.set(key, { req });
  });
}

const BG_EXT = { image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'], video: ['mp4', 'webm', 'mkv', 'mov'] };

function registerWindowTools() {
  ipcMain.handle('win:set', (_e, k, v) => {
    if (!win || win.isDestroyed()) return false;
    try {
      if (k === 'top') win.setAlwaysOnTop(!!v);
      else if (k === 'opacity') win.setOpacity(Math.max(0.3, Math.min(1, Number(v) || 1)));
      else if (k === 'fullscreen') win.setFullScreen(!win.isFullScreen());
      else if (k === 'autostart' && app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!v });
    } catch { /* не поддерживается */ }
    return true;
  });
  // Режимы окна: в окне / без рамок / на весь экран / мини.
  ipcMain.handle('win:info', () => ({ mode: winMode, frameless: winFrameless }));
  ipcMain.handle('win:ctl', (_e, a) => {
    if (!win || win.isDestroyed()) return false;
    if (a === 'min') win.minimize();
    else if (a === 'max') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
    else if (a === 'close') win.close();
    return true;
  });
  ipcMain.handle('tray:set', (_e, on) => { applyTray(on); return !!tray; });
  ipcMain.on('tray:state', (_e, s) => { trayState.playing = !!(s && s.playing); trayState.title = String((s && s.title) || '').slice(0, 120); refreshTray(); });
  ipcMain.handle('win:remember', (_e, on) => { saveWinCfg({ rememberWindow: !!on }); return true; });
  ipcMain.handle('win:mode', (_e, mode) => {
    if (!win || win.isDestroyed() || !WIN_MODES.includes(mode) || mode === winMode) return false;
    const needFrameless = mode === 'borderless' || mode === 'mini';
    const needChange = (mode === 'window' && winFrameless) || (needFrameless && !winFrameless);
    if (needChange) {
      // рамку окна нельзя поменять на лету: сохраняем выбор и перезапускаем программу
      if (winMode !== 'mini' && !win.isFullScreen() && !win.isMaximized()) saveWinCfg({ bounds: win.getBounds() });
      saveWinCfg({ windowMode: mode, frameless: needFrameless });
      app.relaunch();
      app.exit(0);
      return true;
    }
    const cfg = readJson(configFile(), {});
    if (winMode === 'fullscreen') win.setFullScreen(false);
    if (winMode === 'mini') {
      win.setAlwaysOnTop(false);
      win.setMinimumSize(720, 480);
      const b = cfg.bounds;
      win.setSize((b && b.width) || 1100, (b && b.height) || 720);
    }
    if (mode === 'mini') {
      if (!win.isFullScreen() && !win.isMaximized()) saveWinCfg({ bounds: win.getBounds() });
      win.setMinimumSize(360, 420);
      win.setSize(480, 660);
      win.setAlwaysOnTop(true);
    }
    if (mode === 'fullscreen') win.setFullScreen(true);
    winMode = mode;
    saveWinCfg({ windowMode: mode, frameless: winFrameless });
    win.webContents.send('win:state', { mode, frameless: winFrameless });
    return true;
  });
  // Глобальные горячие клавиши (работают при свёрнутом окне).
  ipcMain.handle('keys:set', (_e, list) => {
    try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
    let ok = 0;
    for (const it of Array.isArray(list) ? list.slice(0, 40) : []) {
      if (!it || typeof it.accel !== 'string' || typeof it.action !== 'string') continue;
      try {
        if (globalShortcut.register(it.accel, () => { if (win && !win.isDestroyed()) win.webContents.send('key:action', it.action); })) ok++;
      } catch { /* неверная комбинация */ }
    }
    return ok;
  });
  // Свой фон: копируем выбранный файл в папку приложения, чтобы он не пропал при переносе оригинала.
  ipcMain.handle('bg:choose', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Свой фон',
      properties: ['openFile'],
      filters: [{ name: 'Картинки и видео', extensions: [...BG_EXT.image, ...BG_EXT.video] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const src = r.filePaths[0];
    const ext = path.extname(src).slice(1).toLowerCase();
    const kind = BG_EXT.video.includes(ext) ? 'video' : BG_EXT.image.includes(ext) ? 'image' : null;
    if (!kind) return { error: 'Этот тип файла не поддерживается' };
    if (fs.statSync(src).size > 400 * 1024 * 1024) return { error: 'Файл больше 400 МБ — выбери поменьше' };
    const dst = path.join(bgDir, `bg-${Date.now()}.${ext}`);
    fs.copyFileSync(src, dst);
    return { path: dst, kind };
  });
}

function registerLibrary() {
  registerWindowTools();
  ipcMain.handle('lib:load', () => ({ data: readJson(dataFile(), null), dir: libDir }));
  ipcMain.handle('lib:save', (_e, data) => { try { writeJsonAtomic(dataFile(), data); return true; } catch { return false; } });
  ipcMain.handle('lib:exists', (_e, file) => { try { return allowed(file) && fs.existsSync(file); } catch { return false; } });
  ipcMain.handle('lib:openDir', () => shell.openPath(libDir));
  ipcMain.handle('lib:chooseDir', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Папка для музыки', defaultPath: libDir, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    libDir = r.filePaths[0];
    fs.mkdirSync(libDir, { recursive: true });
    const cfg = readJson(configFile(), {});
    cfg.dir = libDir;
    allowedDirs = Array.from(new Set([...allowedDirs, libDir]));
    cfg.dirs = allowedDirs;
    writeJsonAtomic(configFile(), cfg);
    return libDir;
  });
  // Тексты песен с lrclib.net (бесплатно, без ключа). Кэш на диске, чтобы не ходить в сеть повторно.
  ipcMain.handle('lyrics:get', async (_e, q) => {
    try {
      const dir = path.join(app.getPath('userData'), 'lyrics');
      fs.mkdirSync(dir, { recursive: true });
      const id = require('crypto').createHash('sha1').update(`${q.title}|${q.artist}|${q.duration}`).digest('hex');
      const cf = path.join(dir, id + '.json');
      try { return JSON.parse(fs.readFileSync(cf, 'utf8')); } catch (_) {}
      const u = new URL('https://lrclib.net/api/get');
      u.searchParams.set('track_name', String(q.title || ''));
      u.searchParams.set('artist_name', String(q.artist || ''));
      if (q.duration) u.searchParams.set('duration', String(Math.round(q.duration)));
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 9000);
      let res = await net.fetch(u, { signal: ctl.signal, headers: { 'User-Agent': 'MusicOtto/1.0' } });
      if (res.status === 404) {
        const s = new URL('https://lrclib.net/api/search');
        s.searchParams.set('q', `${q.artist || ''} ${q.title || ''}`.trim());
        res = await net.fetch(s, { signal: ctl.signal, headers: { 'User-Agent': 'MusicOtto/1.0' } });
        clearTimeout(t);
        if (!res.ok) return { none: true };
        const arr = await res.json();
        const hit = (arr || []).find((x) => x.syncedLyrics) || (arr || [])[0];
        const out = hit ? { synced: hit.syncedLyrics || '', plain: hit.plainLyrics || '' } : { none: true };
        if (hit) fs.writeFileSync(cf, JSON.stringify(out));
        return out;
      }
      clearTimeout(t);
      if (!res.ok) return { none: true };
      const j = await res.json();
      const out = { synced: j.syncedLyrics || '', plain: j.plainLyrics || '' };
      fs.writeFileSync(cf, JSON.stringify(out));
      return out;
    } catch (e) { return { error: 'Нет связи с сервисом текстов' }; }
  });
  // Своя картинка: обложка песни/плейлиста или значок/бегунок. Копируем в папку программы.
  ipcMain.handle('img:choose', async (_e, kind) => {
    const r = await dialog.showOpenDialog(win, {
      title: kind === 'cover' ? 'Выбери обложку' : 'Выбери картинку',
      properties: ['openFile'],
      filters: [{ name: 'Картинки', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const src = r.filePaths[0];
    try {
      if (fs.statSync(src).size > 25 * 1024 * 1024) return { error: 'Картинка слишком большая (больше 25 МБ).' };
      const dir = kind === 'cover' ? coversDir : bgDir;
      fs.mkdirSync(dir, { recursive: true });
      const ext = path.extname(src).slice(1).toLowerCase() || 'png';
      const dest = uniquePath(dir, `${kind === 'cover' ? 'own-cover' : 'skin'}-${Date.now().toString(36)}`, ext);
      fs.copyFileSync(src, dest);
      return { path: dest };
    } catch (e) { return { error: 'Не получилось скопировать: ' + String(e.message || e).slice(0, 120) }; }
  });
  // Добавить песни, которые уже есть на ПК: копируем в папку музыки.
  ipcMain.handle('lib:addFiles', async (_e, mode) => {
    const folder = mode === 'folder';
    const r = await dialog.showOpenDialog(win, {
      title: folder ? 'Выбери папку с песнями' : 'Добавить песни',
      properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
      filters: folder ? undefined : [{ name: 'Музыка', extensions: ['mp3', 'm4a', 'flac', 'ogg', 'opus', 'wav', 'aac', 'wma'] }],
    });
    if (r.canceled) return [];
    let paths = r.filePaths;
    if (folder) {
      paths = [];
      const walk = (d, depth) => {
        let ents = [];
        try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const en of ents) {
          const p = path.join(d, en.name);
          if (en.isDirectory()) { if (depth < 4) walk(p, depth + 1); } else if (/\.(mp3|m4a|flac|ogg|opus|wav|aac|wma)$/i.test(en.name)) paths.push(p);
        }
      };
      walk(r.filePaths[0], 0);
    }
    const out = [];
    for (const src of paths.slice(0, 3000)) {
      try {
        const ext = path.extname(src).slice(1).toLowerCase();
        const base = safeName(path.basename(src, path.extname(src))) || 'track';
        const dest = path.resolve(src).startsWith(path.resolve(libDir) + path.sep) ? src : uniquePath(libDir, base, ext);
        if (dest !== src) fs.copyFileSync(src, dest);
        out.push({ file: dest, name: path.basename(src, path.extname(src)), size: fs.statSync(dest).size });
      } catch { /* файл не скопировался */ }
    }
    return out;
  });
  ipcMain.handle('lib:remove', (_e, files) => {
    for (const f of [].concat(files || [])) {
      try { if (allowed(f)) fs.unlinkSync(f); } catch { /* уже нет */ }
    }
    return true;
  });
  ipcMain.handle('lib:cancel', (_e, key) => {
    const d = downloads.get(key);
    if (d) { d.cancelled = true; d.req.destroy(); }
    return true;
  });
  // Скачивание одного трека (и обложки). Возвращает { file, art } или { error }.
  ipcMain.handle('lib:download', async (_e, job) => {
    const part = path.join(libDir, `.otto-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.part`);
    try {
      const res = await getTo(job.url, part, (got, total) => {
        if (win && !win.isDestroyed()) win.webContents.send('dl:progress', { key: job.key, got, total });
      }, job.key);
      const ext = MIME_EXT[res.type] || 'mp3';
      const base = safeName(job.artist && job.artist !== '<unknown>' ? `${job.artist} - ${job.title}` : job.title) || 'track';
      const file = uniquePath(libDir, base, ext);
      fs.renameSync(part, file);
      let art = null;
      if (job.artUrl) {
        try {
          const cp = path.join(coversDir, `${safeName(job.key).slice(0, 60)}-${Date.now()}.jpg`);
          const r = await getTo(job.artUrl, cp);
          if (r.size > 0) art = cp; else fs.unlinkSync(cp);
        } catch { /* у трека может не быть обложки */ }
      }
      return { file, art };
    } catch (e) {
      try { fs.unlinkSync(part); } catch { /* нет файла */ }
      const d = downloads.get(job.key);
      return { error: d && d.cancelled ? 'cancelled' : String(e.message || e) };
    } finally {
      downloads.delete(job.key);
    }
  });
}

function registerFileProtocol() {
  protocol.handle('ottofile', (request) => {
    const cors = { 'Access-Control-Allow-Origin': '*' };
    try {
      const file = new URL(request.url).searchParams.get('p') || '';
      if (!allowed(file) || !fs.existsSync(file)) {
        return new Response('not found', { status: 404, headers: cors });
      }
      const size = fs.statSync(file).size;
      const ext = path.extname(file).slice(1).toLowerCase();
      const headers = { ...cors, 'Content-Type': EXT_MIME[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
      const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
      let start = 0;
      let end = size - 1;
      let status = 200;
      if (m && (m[1] !== '' || m[2] !== '')) {
        if (m[1] === '') { start = Math.max(0, size - Number(m[2])); }
        else { start = Number(m[1]); if (m[2] !== '') end = Math.min(end, Number(m[2])); }
        if (start > end || start >= size) {
          return new Response('', { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
        }
        status = 206;
        headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      }
      headers['Content-Length'] = String(size === 0 ? 0 : end - start + 1);
      const body = size === 0 ? null : Readable.toWeb(fs.createReadStream(file, { start, end }));
      return new Response(body, { status, headers });
    } catch (e) {
      return new Response('error', { status: 500, headers: cors });
    }
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    initDirs(); registerLibrary(); registerFileProtocol();
    require('./webdl').register({ ipcMain, app, getWin: () => win, getLibDir: () => libDir, getCoversDir: () => coversDir, safeName, uniquePath });
    createWindow();
    require('./tgbot').register({ ipcMain, app, net, safeStorage, getWin: () => win, getLibDir: () => libDir, getCoversDir: () => coversDir, safeName, uniquePath, readJson, saveCfg: saveWinCfg, cfgFile: configFile });
  });
}

app.on('window-all-closed', () => {
  clearInterval(updTimer);
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
  try { browser && browser.stop(); } catch (e) {}
  try { bonjour && bonjour.destroy(); } catch (e) {}
  app.quit();
});
