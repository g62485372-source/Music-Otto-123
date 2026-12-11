'use strict';
// Скачивание песен по ссылке (YouTube и другие сайты) через yt-dlp.
// yt-dlp и deno (нужен YouTube для расшифровки ссылок) скачиваются при первом запуске в папку программы
// и обновляются без выпуска новой версии плеера. Работает только в Windows.
const path = require('path');
const fs = require('fs');
const https = require('https');
const { spawn, execFile } = require('child_process');

const YT_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const DENO_URL = 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip';
const FFMPEG_URL = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip';
const DAY = 86400000;

function fetchTo(url, dest, onProgress, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 6) { reject(new Error('слишком много перенаправлений')); return; }
    const req = https.get(url, { headers: { 'User-Agent': 'MusicOtto' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        fetchTo(new URL(res.headers.location, url).toString(), dest, onProgress, hops + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error('http-' + res.statusCode)); return; }
      const total = Number(res.headers['content-length']) || 0;
      let got = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', (c) => { got += c.length; if (onProgress) onProgress(got, total); });
      res.pipe(out);
      out.on('finish', () => resolve());
      out.on('error', reject);
      res.on('error', reject);
    });
    req.setTimeout(30000, () => req.destroy(new Error('таймаут')));
    req.on('error', reject);
  });
}

function register({ ipcMain, app, getWin, getLibDir, getCoversDir, safeName, uniquePath }) {
  const toolsDir = path.join(app.getPath('userData'), 'tools');
  const tmpDir = path.join(app.getPath('userData'), 'webtmp');
  const ytPath = path.join(toolsDir, 'yt-dlp.exe');
  const denoDir = path.join(toolsDir, 'deno');
  const denoPath = path.join(denoDir, 'deno.exe');
  const ffmpegPath = path.join(toolsDir, 'ffmpeg.exe');
  let child = null;
  let busy = false;
  let cancelled = false;

  const send = (ch, payload) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(ch, payload); };
  const state = (text, percent) => send('web:state', { text, percent: percent == null ? null : percent });

  const run = (file, args, opts = {}) => new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: opts.timeout || 120000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
      (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });

  async function ensureTools() {
    fs.mkdirSync(toolsDir, { recursive: true });
    if (!fs.existsSync(ytPath)) {
      state('Скачиваю загрузчик (один раз)…', 0);
      const tmp = ytPath + '.part';
      await fetchTo(YT_URL, tmp, (g, t) => state('Скачиваю загрузчик (один раз)…', t ? Math.round((g / t) * 100) : null));
      fs.renameSync(tmp, ytPath);
    }
    if (!fs.existsSync(denoPath)) {
      try {
        state('Скачиваю помощника для YouTube (один раз)…', 0);
        const zip = path.join(toolsDir, 'deno.zip');
        await fetchTo(DENO_URL, zip, (g, t) => state('Скачиваю помощника для YouTube (один раз)…', t ? Math.round((g / t) * 100) : null));
        fs.mkdirSync(denoDir, { recursive: true });
        await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -Force -LiteralPath '${zip}' -DestinationPath '${denoDir}'`], { timeout: 180000 });
        try { fs.unlinkSync(zip); } catch { /* ignore */ }
      } catch { /* без deno обойдёмся встроенным node из программы */ }
    }
  }

  // ffmpeg нужен только для потоков, которые нельзя скачать напрямую (часть песен SoundCloud). Качаем при первой необходимости.
  async function ensureFfmpeg() {
    if (fs.existsSync(ffmpegPath)) return true;
    try {
      const zip = path.join(toolsDir, 'ffmpeg.zip');
      state('Скачиваю кодек (один раз, около 100 МБ)…', 0);
      await fetchTo(FFMPEG_URL, zip, (g, t) => state('Скачиваю кодек (один раз, около 100 МБ)…', t ? Math.round((g / t) * 100) : null));
      state('Распаковываю кодек…', null);
      const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::OpenRead('${zip}'); $e=$z.Entries | Where-Object { $_.FullName -like '*/bin/ffmpeg.exe' } | Select-Object -First 1; [IO.Compression.ZipFileExtensions]::ExtractToFile($e,'${ffmpegPath}',$true); $z.Dispose()`;
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 240000 });
      try { fs.unlinkSync(zip); } catch { /* ignore */ }
    } catch { /* не вышло */ }
    return fs.existsSync(ffmpegPath);
  }

  async function updateTool() {
    const r = await run(ytPath, ['-U'], { timeout: 120000 });
    try { fs.utimesSync(ytPath, new Date(), new Date()); } catch { /* ignore */ }
    return r;
  }

  // Системный прокси Windows (его ставят многие VPN) в виде адреса, понятного yt-dlp.
  async function systemProxy() {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const en = await run('reg.exe', ['query', key, '/v', 'ProxyEnable'], { timeout: 8000 });
    if (!/0x1\b/.test(en.stdout)) return '';
    const sv = await run('reg.exe', ['query', key, '/v', 'ProxyServer'], { timeout: 8000 });
    const m = /ProxyServer\s+REG_SZ\s+(.+)/.exec(sv.stdout);
    if (!m) return '';
    const parts = m[1].trim().split(';');
    const pick = (p) => parts.map((x) => x.trim()).find((x) => x.toLowerCase().startsWith(p + '='));
    let v = pick('https') || pick('http');
    if (v) return 'http://' + v.slice(v.indexOf('=') + 1);
    v = pick('socks');
    if (v) return 'socks5://' + v.slice(v.indexOf('=') + 1);
    return /^[\w.-]+:\d+$/.test(parts[0].trim()) ? 'http://' + parts[0].trim() : '';
  }

  function splitMeta(info) {
    let title = String(info.title || '').trim() || 'Без названия';
    let artist = String(info.artist || '').split(',')[0].trim();
    if (!artist) {
      const m = /^(.{1,80}?)\s+[-–—]\s+(.+)$/.exec(title);
      if (m) { artist = m[1].trim(); title = m[2].trim(); }
    }
    if (!artist) artist = String(info.channel || info.uploader || '').replace(/\s*-\s*Topic$/i, '').trim();
    return { title, artist: artist || '<unknown>' };
  }

  function baseArgs(url, playlist, proxy) {
    const args = [
      '--newline', '--no-colors', '--ignore-config', '--no-warnings', '--windows-filenames', '--no-mtime',
      '--no-cache-dir', '--write-thumbnail',
      '-f', 'bestaudio[ext=m4a][protocol!*=m3u8]/bestaudio[protocol!*=m3u8]/bestaudio[ext=m4a]/bestaudio/best',
      '-o', path.join(tmpDir, '%(id)s.%(ext)s'),
      '--progress-template', 'download:OTTOP|%(progress._percent_str)s',
      '--print', 'after_move:OTTOJ%(.{id,title,artist,channel,uploader,duration,filepath})j',
      playlist ? '--yes-playlist' : '--no-playlist',
      '--remote-components', 'ejs:github',
    ];
    if (fs.existsSync(denoPath)) args.push('--js-runtimes', `deno:${denoPath}`);
    args.push('--js-runtimes', `node:${process.execPath}`);
    if (typeof proxy === 'string') args.push('--proxy', proxy);
    if (fs.existsSync(ffmpegPath)) args.push('--ffmpeg-location', ffmpegPath);
    args.push('--', url);
    return args;
  }

  function runDownload(url, playlist, onItem, proxy) {
    return new Promise((resolve) => {
      let items = 0;
      let errText = '';
      let buf = '';
      child = spawn(ytPath, baseArgs(url, playlist, proxy), { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      const onLine = (line) => {
        line = line.trim();
        if (line.startsWith('OTTOP|')) { const p = parseFloat(line.slice(6)); if (isFinite(p)) state('Скачиваю…', Math.round(p)); }
        else if (line.startsWith('OTTOJ')) {
          try { const info = JSON.parse(line.slice(5)); items++; onItem(info); } catch { /* строка не разобралась */ }
        } else if (/^ERROR/i.test(line)) errText += line + '\n';
      };
      child.stdout.on('data', (d) => { buf += d.toString('utf8'); const parts = buf.split(/\r?\n/); buf = parts.pop(); parts.forEach(onLine); });
      child.stderr.on('data', (d) => { String(d).split(/\r?\n/).forEach((l) => { if (/^ERROR/i.test(l.trim())) errText += l.trim() + '\n'; }); });
      child.on('error', (e) => { errText += String(e.message); });
      child.on('close', (code) => { if (buf) onLine(buf); child = null; resolve({ code, items, errText }); });
    });
  }

  function finishItem(info) {
    const file = info.filepath;
    if (!file || !fs.existsSync(file)) return null;
    const { title, artist } = splitMeta(info);
    const ext = path.extname(file).slice(1).toLowerCase() || 'm4a';
    const dest = uniquePath(getLibDir(), safeName(artist !== '<unknown>' ? `${artist} - ${title}` : title) || 'track', ext);
    fs.renameSync(file, dest);
    let art = null;
    try {
      const id = String(info.id);
      const th = fs.readdirSync(tmpDir).find((n) => n.startsWith(id + '.') && /\.(jpe?g|png|webp)$/i.test(n));
      if (th) {
        art = path.join(getCoversDir(), `web-${safeName(id)}-${Date.now()}${path.extname(th).toLowerCase()}`);
        fs.renameSync(path.join(tmpDir, th), art);
      }
    } catch { art = null; }
    const dur = Math.round((Number(info.duration) || 0) * 1000);
    return { file: dest, art, title, artist, duration: dur, size: fs.statSync(dest).size };
  }

  ipcMain.handle('web:download', async (_e, job) => {
    if (process.platform !== 'win32') return { error: 'Скачивание из интернета работает в Windows.' };
    if (busy) return { error: 'Уже идёт скачивание. Дождись окончания.' };
    const url = String((job && job.url) || '').trim();
    if (!/^https?:\/\/\S+$/i.test(url)) return { error: 'Это не похоже на ссылку. Вставь адрес, который начинается с https://' };
    busy = true; cancelled = false;
    try {
      fs.mkdirSync(tmpDir, { recursive: true });
      await ensureTools();
      // раз в неделю обновляем загрузчик: YouTube часто меняется
      try { if (Date.now() - fs.statSync(ytPath).mtimeMs > 7 * DAY) { state('Обновляю загрузчик…', null); await updateTool(); } } catch { /* ignore */ }
      state('Скачиваю…', 0);
      let added = 0;
      const onItem = (info) => { const it = finishItem(info); if (it) { added++; send('web:item', it); } };
      const own = String(job.proxy || '').trim();
      let r = await runDownload(url, !!job.playlist, onItem, own || undefined);
      // Ошибки соединения (часто из-за системного прокси от VPN): пробуем прокси из Windows, потом напрямую.
      if (!r.items && !cancelled && !own && /SSL|WRONG_VERSION|proxy|Unable to download|timed out|Connection/i.test(r.errText)) {
        state('Пробую другой способ соединения…', null);
        const sp = await systemProxy().catch(() => '');
        if (sp) r = await runDownload(url, !!job.playlist, onItem, sp);
        if (!r.items && !cancelled) r = await runDownload(url, !!job.playlist, onItem, '');
      }
      if (!r.items && !cancelled && /ffmpeg|ffprobe/i.test(r.errText) && !fs.existsSync(ffmpegPath)) {
        if (await ensureFfmpeg()) { state('Скачиваю…', 0); r = await runDownload(url, !!job.playlist, onItem); }
      }
      if (!r.items && !cancelled) {
        state('Обновляю загрузчик и пробую ещё раз…', null);
        await updateTool();
        r = await runDownload(url, !!job.playlist, onItem);
      }
      if (cancelled) return { cancelled: true, added };
      if (!added) {
        const msg = r.errText.split('\n')[0] || 'Не получилось скачать. Проверь ссылку и интернет.';
        return { error: msg.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/i, '').slice(0, 220) };
      }
      return { ok: true, added };
    } catch (e) {
      return { error: 'Не получилось: ' + String(e.message || e).slice(0, 200) };
    } finally {
      busy = false;
      state('', null);
      try { for (const n of fs.readdirSync(tmpDir)) fs.unlinkSync(path.join(tmpDir, n)); } catch { /* ignore */ }
    }
  });

  ipcMain.handle('web:cancel', () => { cancelled = true; if (child) { try { child.kill(); } catch { /* ignore */ } } return true; });

  ipcMain.handle('web:update', async () => {
    if (process.platform !== 'win32' || busy) return { error: 'Сейчас нельзя' };
    busy = true;
    try {
      fs.mkdirSync(toolsDir, { recursive: true });
      await ensureTools();
      state('Обновляю загрузчик…', null);
      const r = await updateTool();
      const out = (r.stdout + r.stderr).trim().split(/\r?\n/).pop() || '';
      return { ok: !r.err, text: out.slice(0, 160) };
    } catch (e) {
      return { error: String(e.message || e).slice(0, 160) };
    } finally { busy = false; state('', null); }
  });
}

module.exports = { register };
