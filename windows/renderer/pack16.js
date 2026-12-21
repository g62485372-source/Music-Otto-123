'use strict';
// 0.16.0: порядок песен, трей, статистика прослушивания, поиск дубликатов.
(function () {
  const e2 = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- настройки (самый верх списка) ----------
  CUSTOM.unshift({ id: 'order', title: 'Порядок песен и библиотека', items: [
    { id: 'listOrder', type: 'seg', label: 'Как идут песни', def: 'down', options: [['down', 'Сверху вниз'], ['up', 'Снизу вверх']] },
    { id: 'listSort', type: 'seg', label: 'Сортировка', def: 'phone', options: [['phone', 'Как на телефоне'], ['title', 'По названию'], ['artist', 'По исполнителю'], ['duration', 'По длине'], ['size', 'По размеру']] },
    { id: 'trayOn', type: 'toggle', label: 'Крестик сворачивает в трей (музыка не выключается)', def: true },
    { id: '_lib', type: 'actions', label: 'Инструменты', options: [['stats', 'Статистика', 'openStats'], ['dups', 'Найти дубликаты', 'openDups']] },
  ] });

  // ---------- порядок и сортировка ----------
  const _vis = visibleList;
  visibleList = function () {
    let a = _vis();
    const inPl = window.SOCIAL && SOCIAL.mode && SOCIAL.mode() !== 'all' && SOCIAL.mode() !== 'fav';
    const s = cget('listSort');
    if (!inPl && s !== 'phone') {
      const cmp = {
        title: (x, y) => String(x.title).localeCompare(String(y.title), 'ru'),
        artist: (x, y) => String(x.artist || '').localeCompare(String(y.artist || ''), 'ru') || String(x.title).localeCompare(String(y.title), 'ru'),
        duration: (x, y) => (x.duration || 0) - (y.duration || 0),
        size: (x, y) => (x.size || 0) - (y.size || 0),
      }[s];
      if (cmp) a = a.slice().sort(cmp);
    }
    return cget('listOrder') === 'up' ? a.slice().reverse() : a;
  };
  let lastOrd = '';
  // ---------- трей ----------
  let lastTray;
  const sendTray = () => {
    if (!hasOtto || !window.otto.trayState) return;
    const t = currentTrack();
    window.otto.trayState({ playing: !audio.paused, title: t ? `${t.title}${t.artist ? ' — ' + t.artist : ''}` : '' });
  };
  if (hasOtto && window.otto.onTrayCmd) {
    window.otto.onTrayCmd((c) => { if (c === 'toggle') togglePlay(); else if (c === 'next') next(false); else if (c === 'prev') prev(); });
  }
  audio.addEventListener('play', sendTray); audio.addEventListener('pause', sendTray);
  const _unp = updateNowPlaying;
  updateNowPlaying = function (t) { _unp(t); sendTray(); };

  const _ap = applyCustom;
  applyCustom = function () {
    _ap();
    const o = cget('listOrder') + '|' + cget('listSort');
    if (o !== lastOrd) { lastOrd = o; applyFilter(); }
    const tr = cget('trayOn');
    if (hasOtto && window.otto.setTray && tr !== lastTray) { lastTray = tr; window.otto.setTray(tr); }
  };

  // ---------- общие окна ----------
  const mkDlg = (id, title) => {
    const d = document.createElement('div');
    d.id = id; d.className = 'modal hidden'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', title);
    d.innerHTML = `<div class="modal-card"><div class="set-head"><span>${title}</span><button class="x" aria-label="Закрыть">✕</button></div><div class="dlg-body hidden-list"></div></div>`;
    document.body.appendChild(d);
    const close = () => d.classList.add('hidden');
    d.querySelector('.x').onclick = close;
    d.addEventListener('mousedown', (e) => { if (e.target === d) close(); });
    d.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    return { d, body: d.querySelector('.dlg-body'), open: () => d.classList.remove('hidden'), close };
  };

  // ---------- статистика ----------
  const SKEY = 'ottoStats';
  let st = { days: {}, tracks: {} };
  try { st = Object.assign(st, JSON.parse(localStorage.getItem(SKEY) || '{}')); } catch { /* пусто */ }
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let dirty = false, lastT = null, sess = { key: '', sec: 0, counted: false };
  const persist = () => { if (!dirty) return; dirty = false; try { localStorage.setItem(SKEY, JSON.stringify(st)); } catch { /* ignore */ } };
  setInterval(persist, 15000);
  window.addEventListener('pagehide', persist);
  audio.addEventListener('timeupdate', () => {
    const t = audio.currentTime;
    const cur = currentTrack();
    if (lastT !== null && !audio.paused && cur) {
      const dt = t - lastT;
      if (dt > 0 && dt < 1.5) {
        if (sess.key !== cur.key) sess = { key: cur.key, sec: 0, counted: false };
        const k = dayKey();
        st.days[k] = (st.days[k] || 0) + dt;
        const r = st.tracks[cur.key] || (st.tracks[cur.key] = { t: cur.title, a: cur.artist || '', sec: 0, n: 0 });
        r.sec += dt; r.t = cur.title; r.a = cur.artist || '';
        sess.sec += dt;
        if (!sess.counted && sess.sec >= 30) { sess.counted = true; r.n++; }
        dirty = true;
      }
    }
    lastT = t;
  });
  audio.addEventListener('seeking', () => { lastT = null; });
  audio.addEventListener('pause', () => { lastT = null; persist(); });

  const fmt = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h} ч ${m} мин` : `${m} мин`; };
  const stats = mkDlg('statsDlg', 'Статистика');
  function drawStats() {
    persist();
    const days = [];
    for (let i = 13; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push([dayKey(d), d]); }
    const total = Object.values(st.days).reduce((a, b) => a + b, 0);
    const today = st.days[dayKey()] || 0;
    const week = days.slice(-7).reduce((a, [k]) => a + (st.days[k] || 0), 0);
    const max = Math.max(60, ...days.map(([k]) => st.days[k] || 0));
    const tr = Object.values(st.tracks);
    const topT = tr.slice().sort((a, b) => b.sec - a.sec).slice(0, 5);
    const art = {};
    for (const r of tr) if (r.a) art[r.a] = (art[r.a] || 0) + r.sec;
    const topA = Object.entries(art).sort((a, b) => b[1] - a[1]).slice(0, 5);
    if (!total) { stats.body.innerHTML = '<div class="note">Пока пусто. Послушай музыку, и здесь появится статистика.</div>'; return; }
    stats.body.innerHTML = `
      <div class="st-cards"><div><b>${fmt(today)}</b><small>сегодня</small></div><div><b>${fmt(week)}</b><small>за 7 дней</small></div><div><b>${fmt(total)}</b><small>всего</small></div></div>
      <div class="st-bars">${days.map(([k, d]) => `<div class="st-col" title="${d.getDate()}.${d.getMonth() + 1}: ${fmt(st.days[k] || 0)}"><i style="height:${Math.max(2, Math.round(((st.days[k] || 0) / max) * 100))}%"></i><span>${d.getDate()}</span></div>`).join('')}</div>
      <h4>Любимые песни</h4>${topT.map((r, i) => `<div class="st-row"><span>${i + 1}</span><div>${e2(r.t)}<small>${e2(r.a)}</small></div><em>${r.n ? r.n + ' раз · ' : ''}${fmt(r.sec)}</em></div>`).join('')}
      <h4>Любимые исполнители</h4>${topA.map(([n, s], i) => `<div class="st-row"><span>${i + 1}</span><div>${e2(n)}</div><em>${fmt(s)}</em></div>`).join('') || '<div class="note">Нет данных</div>'}
      <div class="dlg-foot"><button id="stReset" class="ghost">Сбросить статистику</button></div>`;
    const rb = stats.body.querySelector('#stReset');
    rb.onclick = () => { if (rb.dataset.sure) { st = { days: {}, tracks: {} }; dirty = true; persist(); drawStats(); } else { rb.dataset.sure = 1; rb.textContent = 'Точно сбросить?'; } };
  }

  // ---------- дубликаты ----------
  const NOISE = /\b(official|officially|audio|video|music video|lyrics?|lyric video|hq|hd|4k|remastered|remaster|mv|clip|full|version|original mix|премьера|клип|текст|слова|аудио|официальный|официальное)\b/g;
  const norm = (s) => String(s || '').toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(NOISE, ' ').replace(/\b(feat|ft)\.?\b.*$/, ' ').replace(/[^\p{L}\p{N}]+/gu, '');
  // название без «Исполнитель - » в начале (на SoundCloud и из Telegram так часто пишут)
  function cleanTitle(r) {
    const raw = String(r.title || '').replace(/\.(mp3|m4a|ogg|flac|wav|opus|aac)$/i, '');
    const parts = raw.split(/\s+[-–—|:]\s+/);
    const a = norm(r.artist);
    if (parts.length >= 2) {
      const p0 = norm(parts[0]), rest = norm(parts.slice(1).join(' '));
      const pl = norm(parts[parts.length - 1]);
      if (p0 && rest && (!a || a.includes(p0) || p0.includes(a) || true)) {
        if (a && (a.includes(p0) || p0.includes(a))) return rest;
        if (a && (a.includes(pl) || pl.includes(a))) return norm(parts.slice(0, -1).join(' '));
        return rest; // «Исполнитель - Песня» без совпадения с полем артиста
      }
    }
    return norm(raw);
  }
  function findDups() {
    const recs = Object.values(lib.tracks).filter((r) => r.status === 'visible');
    const used = new Set(), groups = [];
    const by = (fn, tol) => {
      const m = new Map();
      for (const r of recs) { if (used.has(r.key)) continue; const k = fn(r); if (k) (m.get(k) || m.set(k, []).get(k)).push(r); }
      for (const g of m.values()) {
        if (g.length < 2) continue;
        g.sort((a, b) => a.duration - b.duration);
        // в одну группу — только песни, близкие по длине (до 6 сек)
        let cur = [g[0]];
        const flush = () => { if (cur.length > 1) { groups.push(cur); cur.forEach((x) => used.add(x.key)); } };
        for (let i = 1; i < g.length; i++) { if (Math.abs(g[i].duration - cur[cur.length - 1].duration) <= tol) cur.push(g[i]); else { flush(); cur = [g[i]]; } }
        flush();
      }
    };
    by((r) => (r.size && r.duration ? `s${r.size}|${Math.round(r.duration / 1000)}` : ''), 6000);
    by((r) => { const t = cleanTitle(r), a = norm(r.artist); return t && a ? `${a}|${t}` : ''; }, 8000);
    // по названию без исполнителя (разные подписи одной песни), длина почти одинаковая
    by((r) => { const t = cleanTitle(r); return t.length >= 6 ? `t|${t}` : ''; }, 5000);
    return groups.map((g) => g.sort((a, b) => (b.local ? 1 : 0) - (a.local ? 1 : 0) || (b.size || 0) - (a.size || 0)));
  }
  const dups = mkDlg('dupDlg', 'Дубликаты');
  const mb = (n) => (n ? (n / 1048576).toFixed(1) + ' МБ' : '');
  const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
  // Группы, про которые пользователь сказал «оставить обе».
  const ignKey = 'ottoDupIgnore';
  const ign = () => { try { return JSON.parse(localStorage.getItem(ignKey) || '{}'); } catch { return {}; } };
  const sig = (g) => g.map((r) => r.key).sort().join('#');
  function drawDups() {
    const ig = ign();
    const gs = findDups().filter((g) => !ig[sig(g)]);
    if (!gs.length) { dups.body.innerHTML = '<div class="note">Дубликатов не нашёл. Все песни разные.</div><div class="dlg-foot"><button id="dupClose" class="ghost">Закрыть</button></div>'; dups.body.querySelector('#dupClose').onclick = dups.close; return; }
    const extra = gs.reduce((a, g) => a + g.length - 1, 0);
    dups.body.innerHTML = `<div class="note">Нашёл групп одинаковых песен: ${gs.length}, лишних: ${extra}. В каждой группе остаётся первая (лучше та, что на ПК). С лишними можно сделать три вещи: <b>скрыть</b> (вернуть можно в «Скрытые и удалённые»), <b>удалить</b> (файл на ПК стирается; на телефоне песня остаётся, но в списке её не будет) или <b>оставить</b> обе.</div>
      <div class="dlg-foot"><button id="dupAllHide" class="ghost">Скрыть все лишние (${extra})</button><button id="dupAllDel" class="ghost">Удалить все лишние (${extra})</button><button id="dupClose" class="ghost">Закрыть</button></div>` +
      gs.map((g, gi) => `<div class="dup-g" data-g="${gi}">${g.map((r, i) => `<div class="dup-r ${i ? 'extra' : 'keep'}"><div>${e2(r.title)}<small>${e2(r.artist || '—')} · ${mmss(r.duration)} · ${r.local ? 'на ПК' : 'на телефоне'} ${mb(r.size)}</small></div><em>${i ? 'лишняя' : 'оставить'}</em></div>`).join('')}<div class="dlg-foot"><button class="ghost dup-hide">Скрыть лишние (${g.length - 1})</button><button class="ghost dup-del">Удалить лишние</button><button class="ghost dup-keep">Оставить обе</button></div></div>`).join('');
    const hide = (g) => g.slice(1).forEach((r) => hideTrack(r.key));
    const del = async (g) => { for (const r of g.slice(1)) await removeTrack(r.key); };
    const sure = (btn, text, fn) => { btn.onclick = () => { if (btn.dataset.sure) fn(); else { btn.dataset.sure = 1; btn.textContent = text; } }; };
    dups.body.querySelector('#dupClose').onclick = dups.close;
    dups.body.querySelector('#dupAllHide').onclick = () => { gs.forEach(hide); toast(`Скрыто песен: ${extra}`); drawDups(); };
    sure(dups.body.querySelector('#dupAllDel'), 'Точно удалить все?', async () => { for (const g of gs) await del(g); drawDups(); });
    dups.body.querySelectorAll('.dup-g').forEach((box) => {
      const g = gs[+box.dataset.g];
      box.querySelector('.dup-hide').onclick = () => { hide(g); drawDups(); };
      sure(box.querySelector('.dup-del'), 'Точно удалить?', async () => { await del(g); drawDups(); });
      box.querySelector('.dup-keep').onclick = () => { const m = ign(); m[sig(g)] = 1; try { localStorage.setItem(ignKey, JSON.stringify(m)); } catch {} drawDups(); };
    });
  }

  // Кнопка «Проверить дубликаты» — самая первая в настройках.
  const topBtn = () => {
    const head = document.querySelector('#settings .set-head, .settings .set-head');
    if (!head || document.getElementById('dupTopBtn')) return;
    const b = document.createElement('button');
    b.id = 'dupTopBtn'; b.className = 'ghost'; b.textContent = 'Проверить дубликаты песен';
    b.style.cssText = 'margin:8px 0;width:100%;padding:12px;border-radius:12px';
    b.onclick = () => ACTIONS.openDups();
    head.insertAdjacentElement('afterend', b);
  };
  topBtn(); new MutationObserver(topBtn).observe(document.body, { childList: true, subtree: true });

  Object.assign(ACTIONS, {
    openStats() { drawStats(); stats.open(); },
    openDups() { drawDups(); dups.open(); },
  });

  renderCustom(); applyCustom();
})();
