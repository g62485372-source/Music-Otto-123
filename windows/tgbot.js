'use strict';
// Личный Telegram-бот: пересылаешь ему песни, плеер сам скачивает их в библиотеку.
// Связь через net.fetch (сеть Chromium): понимает системный прокси Windows, как у VPN-программ.
const fs = require('fs');
const path = require('path');

const AUDIO_EXT = /\.(mp3|m4a|flac|ogg|opus|wav|aac|wma)$/i;
const MAX = 20 * 1024 * 1024; // лимит обычного Bot API на скачивание

function register({ ipcMain, app, net, safeStorage, getWin, getLibDir, getCoversDir, safeName, uniquePath, readJson, saveCfg, cfgFile }) {
  let token = '', username = '', owner = 0, offset = 0;
  let running = false, loopId = 0, msg = '', busy = 0, got = 0, failed = 0, replyTimer = null;

  const send = (ch, p) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(ch, p); };
  const state = (m) => { msg = m || msg; send('tg:state', { running, username, paired: !!owner, msg, busy: busy > 0 }); };

  const enc = (s) => {
    try { if (safeStorage && safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(s).toString('base64'); } catch { /* без шифра */ }
    return 'raw:' + s;
  };
  const dec = (s) => {
    try {
      if (String(s).startsWith('enc:')) return safeStorage.decryptString(Buffer.from(s.slice(4), 'base64'));
      if (String(s).startsWith('raw:')) return s.slice(4);
    } catch { /* не расшифровать */ }
    return '';
  };

  async function api(method, body, timeoutMs = 15000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await net.fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: ctl.signal,
      });
      const j = await res.json().catch(() => ({}));
      if (!j.ok) { const e = new Error(j.description || `HTTP ${res.status}`); e.code = j.error_code || res.status; throw e; }
      return j.result;
    } finally { clearTimeout(t); }
  }
  async function download(fileId, dest) {
    const f = await api('getFile', { file_id: fileId });
    const res = await net.fetch(`https://api.telegram.org/file/bot${token}/${f.file_path}`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    return f.file_path;
  }
  const say = (text) => (owner ? api('sendMessage', { chat_id: owner, text }).catch(() => {}) : null);

  function summary() {
    clearTimeout(replyTimer);
    replyTimer = setTimeout(() => {
      if (!got && !failed) return;
      const parts = [];
      if (got) parts.push(`Принято песен: ${got}`);
      if (failed) parts.push(`Не получилось: ${failed} (файл больше 20 МБ или ошибка)`);
      say(parts.join('\n') + '\nОни уже в плеере.');
      got = 0; failed = 0;
    }, 4000);
  }

  async function takeAudio(m) {
    const a = m.audio || (m.document && (/^audio\//.test(m.document.mime_type || '') || AUDIO_EXT.test(m.document.file_name || '')) ? m.document : null);
    if (!a) return false;
    if (a.file_size && a.file_size > MAX) { failed++; summary(); return true; }
    busy++; state('Скачиваю песни…');
    try {
      let artist = String(a.performer || '').trim(), title = String(a.title || '').trim();
      const fname = String(a.file_name || '');
      if (!title) {
        const base = fname.replace(/\.[^.]+$/, '');
        const mm = /^(.{1,80}?)\s+[-–—]\s+(.+)$/.exec(base);
        if (mm) { if (!artist) artist = mm[1].trim(); title = mm[2].trim(); } else title = base || 'Без названия';
      }
      if (!artist) artist = '<unknown>';
      const ext = (path.extname(fname).slice(1) || (/mpeg/.test(a.mime_type || '') ? 'mp3' : /mp4|m4a|aac/.test(a.mime_type || '') ? 'm4a' : /ogg|opus/.test(a.mime_type || '') ? 'ogg' : 'mp3')).toLowerCase();
      const dest = uniquePath(getLibDir(), safeName(artist !== '<unknown>' ? `${artist} - ${title}` : title) || 'track', ext);
      await download(a.file_id, dest);
      let art = null;
      const th = a.thumbnail || a.thumb;
      if (th && th.file_id) {
        try { art = path.join(getCoversDir(), `tg-${Date.now()}-${Math.floor(Math.random() * 1e4)}.jpg`); await download(th.file_id, art); } catch { art = null; }
      }
      send('web:item', { file: dest, art, title, artist, duration: Math.round((a.duration || 0) * 1000), size: fs.statSync(dest).size });
      got++;
    } catch { failed++; }
    busy--; state(busy ? '' : 'Жду песни…'); summary();
    return true;
  }

  async function handle(m) {
    const from = m.from && m.from.id;
    if (!owner) {
      owner = from; saveCfg({ tgOwner: owner });
      await api('sendMessage', { chat_id: m.chat.id, text: 'Привет! Я бот Music Otto. Теперь я слушаюсь только тебя. Пересылай мне песни, и они появятся в плеере на ПК.' }).catch(() => {});
      state('Бот привязан к тебе');
      if (!(m.audio || m.document)) return;
    }
    if (from !== owner) { api('sendMessage', { chat_id: m.chat.id, text: 'Это личный бот.' }).catch(() => {}); return; }
    if (await takeAudio(m)) return;
    if (m.text && !/^\/start/.test(m.text)) say('Пришли мне песню (или перешли из канала) файлом-аудио. Текст я не понимаю.');
  }

  async function loop(id) {
    while (running && id === loopId) {
      try {
        const ups = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] }, 40000);
        if (id !== loopId) return;
        if (msg.startsWith('Нет связи')) state('Жду песни…');
        for (const u of ups) {
          offset = u.update_id + 1; saveCfg({ tgOffset: offset });
          if (u.message) await handle(u.message);
        }
      } catch (e) {
        if (id !== loopId) return;
        if (e.code === 401) { running = false; state('Ключ не подошёл. Проверь, что скопирован целиком.'); return; }
        state(e.code === 409 ? 'Бот открыт ещё где-то. Закрой другую копию.' : 'Нет связи с Telegram. Если он у тебя заблокирован, включи VPN на весь компьютер.');
        await new Promise((r) => setTimeout(r, 8000));
      }
    }
  }

  async function start(tk) {
    token = tk; loopId++;
    const me = await api('getMe', {}, 15000);
    username = me.username || ''; running = true;
    state('Жду песни…');
    loop(loopId);
    return me;
  }
  function stop() { running = false; loopId++; clearTimeout(replyTimer); state('Отключено'); }

  ipcMain.handle('tg:connect', async (_e, tk) => {
    // вытаскиваем ключ из вставленного текста: лишние пробелы, точка в конце, кавычки не мешают
    const mt = String(tk || '').match(/\d{6,12}:[\w-]{30,60}/);
    tk = mt ? mt[0] : '';
    if (!tk) return { error: 'Это не похоже на ключ. Он выглядит как 123456789:AAH... (его дал @BotFather).' };
    try {
      owner = readJson(cfgFile(), {}).tgOwner || 0; offset = readJson(cfgFile(), {}).tgOffset || 0;
      const me = await start(tk);
      saveCfg({ tgToken: enc(tk) });
      return { ok: true, username: me.username || '', paired: !!owner };
    } catch (e) {
      running = false;
      return { error: e.code === 401 || e.code === 404 ? 'Telegram не принял ключ. Проверь, что скопирован целиком.' : 'Нет связи с Telegram. Если он у тебя заблокирован, включи VPN на весь компьютер.' };
    }
  });
  ipcMain.handle('tg:disconnect', () => { stop(); saveCfg({ tgToken: '', tgOwner: 0, tgOffset: 0 }); owner = 0; offset = 0; token = ''; username = ''; state('Отключено'); return true; });
  ipcMain.handle('tg:status', () => ({ running, username, paired: !!owner, msg, has: !!readJson(cfgFile(), {}).tgToken }));

  // автозапуск, если ключ уже сохранён
  const cfg = readJson(cfgFile(), {});
  if (cfg.tgToken) {
    const tk = dec(cfg.tgToken);
    owner = cfg.tgOwner || 0; offset = cfg.tgOffset || 0;
    if (tk) setTimeout(() => start(tk).catch(() => { running = true; token = tk; state('Нет связи с Telegram. Если он у тебя заблокирован, включи VPN на весь компьютер.'); loop(++loopId); }), 3000);
  }
}
module.exports = { register };
