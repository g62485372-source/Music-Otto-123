'use strict';
// Лайки (избранное), плейлисты и свои обложки песен и плейлистов.
(function () {
  if (!lib.playlists) lib.playlists = {};
  let listMode = 'all'; // 'all' | 'fav' | id плейлиста
  const pls = () => (lib.playlists = lib.playlists || {});
  const plArr = () => Object.values(pls()).sort((a, b) => (a.ts || 0) - (b.ts || 0));
  const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-8-4.9-8-11A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.5c0 6.1-8 11-8 11z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
  const picUrl = (p) => (p && hasOtto ? window.otto.localUrl(p) : '');

  // ---- список по режиму ----
  const _visible = visibleList;
  visibleList = function () {
    const base = _visible();
    if (listMode === 'fav') return base.filter((r) => r.fav);
    const pl = pls()[listMode];
    if (pl) {
      const idx = new Map(pl.keys.map((k, i) => [k, i]));
      return base.filter((r) => idx.has(r.key)).sort((a, b) => idx.get(a.key) - idx.get(b.key));
    }
    return base;
  };
  function setMode(m) {
    listMode = m === 'fav' || pls()[m] ? m : 'all';
    applyFilter();
    drawChip();
  }

  // ---- плашка «сейчас показан плейлист» ----
  const chip = document.createElement('button');
  chip.id = 'viewChip';
  chip.className = 'ghost hidden';
  chip.title = 'Вернуться ко всем песням';
  $('#count').after(chip);
  chip.onclick = () => setMode('all');
  function drawChip() {
    const pl = pls()[listMode];
    if (listMode === 'all') { chip.classList.add('hidden'); return; }
    chip.classList.remove('hidden');
    chip.textContent = (listMode === 'fav' ? '♥ Избранное' : '☰ ' + pl.name) + '  ✕';
  }

  // ---- кнопки в шапке и у плеера ----
  const plBtn = document.createElement('button');
  plBtn.id = 'plBtn'; plBtn.className = 'ghost'; plBtn.textContent = 'Плейлисты';
  plBtn.title = 'Избранное и плейлисты';
  $('#libBtn').before(plBtn);

  const likeBtn = document.createElement('button');
  likeBtn.id = 'likeBtn'; likeBtn.className = 'icon'; likeBtn.title = 'В избранное'; likeBtn.setAttribute('aria-label', 'В избранное');
  likeBtn.innerHTML = HEART;
  $('#repeatBtn').after(likeBtn);
  function drawLike() {
    const t = currentTrack();
    const r = t && lib.tracks[t.key];
    likeBtn.classList.toggle('on', !!(r && r.fav));
    likeBtn.disabled = !r;
  }
  function toggleFav(key) {
    const r = lib.tracks[key];
    if (!r) return;
    r.fav = !r.fav;
    if (!r.fav) delete r.fav;
    saveLib();
    applyFilter(); drawLike();
    toast(r.fav ? 'В избранном ♥' : 'Убрано из избранного');
  }
  likeBtn.onclick = () => { const t = currentTrack(); if (t) toggleFav(t.key); };

  const _unp = updateNowPlaying;
  updateNowPlaying = function (t) { _unp(t); drawLike(); };
  const _row = rowHtml;
  rowHtml = function (t, i, cur) {
    const h = _row(t, i, cur);
    const r = lib.tracks[t.key];
    return r && r.fav ? h.replace('class="row', 'class="row fav') : h;
  };

  // ---- меню «⋮» ----
  function pickImage(kind) {
    if (!hasOtto || !window.otto.chooseImage) { toast('Картинки выбираются в установленной программе'); return Promise.resolve(null); }
    return window.otto.chooseImage(kind).then((r) => {
      if (!r) return null;
      if (r.error) { toast(r.error, 5000); return null; }
      return r.path;
    });
  }
  const dropFile = (p) => { if (p && hasOtto) window.otto.removeFiles([p]); };

  async function setTrackCover(key) {
    const r = lib.tracks[key];
    const p = await pickImage('cover');
    if (!r || !p) return;
    if (r.customArt) dropFile(r.art);
    r.art = p; r.customArt = true;
    saveLib(true);
    refreshAfterArt(key);
    toast('Обложка поставлена');
  }
  function resetTrackCover(key) {
    const r = lib.tracks[key];
    if (!r || !r.customArt) return;
    dropFile(r.art);
    r.art = null; delete r.customArt;
    saveLib(true);
    refreshAfterArt(key);
    toast('Обложка сброшена');
  }
  function refreshAfterArt(key) {
    applyFilter();
    const t = currentTrack();
    if (t && t.key === key) updateNowPlaying(t);
  }

  const _menu = renderMenu;
  renderMenu = function (r, confirmDelete = false) {
    _menu(r, confirmDelete);
    if (confirmDelete) return;
    const hr = menuEl.querySelector('hr');
    const add = (label, fn) => {
      const b = document.createElement('button');
      b.textContent = label; b.setAttribute('role', 'menuitem');
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      menuEl.insertBefore(b, hr);
    };
    add(r.fav ? 'Убрать из избранного' : 'В избранное ♥', () => { closeMenu(); toggleFav(r.key); });
    add('В плейлист…', () => { plSubmenu(r); });
    const pl = pls()[listMode];
    if (pl) add('Убрать из этого плейлиста', () => { closeMenu(); pl.keys = pl.keys.filter((k) => k !== r.key); saveLib(); applyFilter(); drawChip(); });
    add('Своя обложка…', () => { closeMenu(); setTrackCover(r.key); });
    if (r.customArt) add('Сбросить обложку', () => { closeMenu(); resetTrackCover(r.key); });
  };
  function plSubmenu(r) {
    menuEl.innerHTML = '';
    const mk = (label, fn, cls) => {
      const b = document.createElement('button');
      b.textContent = label; b.setAttribute('role', 'menuitem'); if (cls) b.className = cls;
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      menuEl.appendChild(b);
    };
    const all = plArr();
    if (!all.length) { const n = document.createElement('div'); n.className = 'note'; n.textContent = 'Плейлистов пока нет'; menuEl.appendChild(n); }
    for (const p of all) {
      const has = p.keys.includes(r.key);
      mk((has ? '✓ ' : '') + p.name, () => {
        p.keys = has ? p.keys.filter((k) => k !== r.key) : [...p.keys, r.key];
        saveLib(); applyFilter(); drawChip();
        plSubmenu(r); placeMenu(menuEl._btn);
      });
    }
    menuEl.appendChild(document.createElement('hr'));
    mk('+ Новый плейлист', () => { closeMenu(); const p = newPlaylist('Новый плейлист'); p.keys.push(r.key); saveLib(); openDlg(p.id); toast('Плейлист создан — назови его'); });
    mk('Назад', () => { renderMenu(r); placeMenu(menuEl._btn); });
    placeMenu(menuEl._btn);
  }

  function newPlaylist(name) {
    const id = 'p' + Date.now().toString(36) + Math.floor(Math.random() * 1e3).toString(36);
    const p = { id, name: name || 'Новый плейлист', cover: null, keys: [], ts: Date.now() };
    pls()[id] = p;
    return p;
  }

  // ---- окно «Плейлисты» ----
  const dlg = document.createElement('div');
  dlg.id = 'plDlg'; dlg.className = 'modal hidden'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-label', 'Плейлисты');
  dlg.innerHTML = '<div class="modal-card"><div class="set-head"><span>Плейлисты</span><button class="x" aria-label="Закрыть">✕</button></div><div id="plBody" class="hidden-list"></div><div class="modal-foot"><input id="plNew" type="text" maxlength="60" placeholder="Название нового плейлиста" autocomplete="off"><button id="plAdd" class="ghost">Создать</button></div></div>';
  document.body.appendChild(dlg);
  const body = dlg.querySelector('#plBody');
  let editing = null;
  const count = (keys) => keys.filter((k) => lib.tracks[k] && lib.tracks[k].status === 'visible').length;
  const cover = (p) => (p.cover ? `<img src="${esc(picUrl(p.cover))}" alt="">` : '<span>☰</span>');

  function draw() {
    const favN = Object.values(lib.tracks).filter((r) => r.fav && r.status === 'visible').length;
    let h = `<div class="pl-row" data-m="all"><div class="pl-cov"><span>♪</span></div><div class="pl-name">Все песни</div></div>
      <div class="pl-row" data-m="fav"><div class="pl-cov"><span>♥</span></div><div class="pl-name">Избранное<small>${favN}</small></div></div>`;
    for (const p of plArr()) {
      h += `<div class="pl-row" data-m="${esc(p.id)}"><div class="pl-cov">${cover(p)}</div>
        <div class="pl-name">${editing === p.id ? `<input class="pl-edit" value="${esc(p.name)}" maxlength="60">` : esc(p.name)}<small>${count(p.keys)}</small></div>
        <div class="pl-act"><button data-a="ren">${editing === p.id ? 'Готово' : 'Имя'}</button><button data-a="cov">Обложка</button>${p.cover ? '<button data-a="nocov">✕</button>' : ''}<button data-a="del" class="danger">Удалить</button></div></div>`;
    }
    body.innerHTML = h;
    const inp = body.querySelector('.pl-edit');
    if (inp) { inp.focus(); inp.select(); }
  }
  function openDlg(editId) { editing = editId || null; draw(); dlg.classList.remove('hidden'); }
  function closeDlg() { dlg.classList.add('hidden'); editing = null; }
  plBtn.onclick = () => openDlg();
  dlg.querySelector('.x').onclick = closeDlg;
  dlg.addEventListener('mousedown', (e) => { if (e.target === dlg) closeDlg(); });
  dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeDlg(); } if (e.key === 'Enter' && e.target.classList.contains('pl-edit')) body.querySelector('[data-a=ren]')?.click(); });

  const addNew = () => {
    const inp = $('#plNew');
    const name = inp.value.trim();
    if (!name) { inp.focus(); return; }
    newPlaylist(name); inp.value = ''; saveLib(); draw();
  };
  $('#plAdd').onclick = addNew;
  $('#plNew').addEventListener('keydown', (e) => { if (e.key === 'Enter') addNew(); });

  const delPending = new Set();
  body.addEventListener('click', async (e) => {
    const row = e.target.closest('.pl-row');
    if (!row || e.target.classList.contains('pl-edit')) return;
    const id = row.dataset.m;
    const a = e.target.closest('button')?.dataset.a;
    const p = pls()[id];
    if (!a) { setMode(id); closeDlg(); return; }
    if (a === 'ren') {
      if (editing === id) { const v = row.querySelector('.pl-edit')?.value.trim(); if (v) p.name = v; editing = null; saveLib(); drawChip(); } else editing = id;
      draw();
    } else if (a === 'cov') {
      const path = await pickImage('cover');
      if (path) { dropFile(p.cover); p.cover = path; saveLib(); draw(); }
    } else if (a === 'nocov') {
      dropFile(p.cover); p.cover = null; saveLib(); draw();
    } else if (a === 'del') {
      if (!delPending.has(id)) { delPending.add(id); e.target.textContent = 'Точно?'; setTimeout(() => { delPending.delete(id); if (e.target.isConnected) e.target.textContent = 'Удалить'; }, 3000); return; }
      delPending.delete(id);
      dropFile(p.cover); delete pls()[id];
      if (listMode === id) setMode('all');
      saveLib(); draw();
    }
  });

  // ---- горячая клавиша «Лайк» ----
  if (typeof KEY_ACTIONS !== 'undefined') KEY_ACTIONS.push(['like', 'В избранное', 'KeyF']);
  if (typeof runKeyAction === 'function') {
    const _rk = runKeyAction;
    runKeyAction = function (id) { if (id === 'like') { likeBtn.click(); return; } _rk(id); };
  }

  window.SOCIAL = { mode: () => listMode, setMode, toggleFav, openDlg };
  drawLike();
  applyFilter();
})();
