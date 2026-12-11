'use strict';
// Расширенная кастомизация: свои стили, свой CSS, конструктор раскладки, цвета по обложке, горячие клавиши.
// Грузится после app.js и пользуется его общими функциями (settings, CUSTOM, cget, applyCustom ...).

settings.layout = settings.layout && typeof settings.layout === 'object' ? settings.layout : {};
settings.userPresets = Array.isArray(settings.userPresets) ? settings.userPresets : [];
settings.keys = settings.keys && typeof settings.keys === 'object' ? settings.keys : {};
if (typeof settings.css !== 'string') settings.css = '';

const persist = () => store.set('settings', settings);
const clone = (o) => JSON.parse(JSON.stringify(o));

// ===================== Свой CSS =====================
const userCssEl = document.createElement('style');
userCssEl.id = 'userCss';
document.head.appendChild(userCssEl);
const applyUserCss = () => { userCssEl.textContent = settings.css || ''; };

const SNIPPETS = [
  ['Прозрачный список', '.lib { background: transparent !important; border-color: transparent !important; }'],
  ['Крупные кнопки', 'button.icon { transform: scale(1.25); }'],
  ['Название капсом', '.side-title { text-transform: uppercase; letter-spacing: .02em; }'],
  ['Без рамок', '* { border-color: transparent !important; }'],
  ['Градиент фона', '.stage-bg { background: linear-gradient(160deg, #000, #16162a 60%, #000); }'],
];

function renderCssEditor(box) {
  box.innerHTML = `
    <div class="css-help">Любые стили. Работает сразу. Если что-то сломал — нажми <b>Ctrl + Alt + 0</b>, и свой CSS отключится.</div>
    <div class="seg css-snips"></div>
    <textarea id="userCssBox" spellcheck="false" rows="9" placeholder="/* например */\n.side-title { color: #ffd166; }"></textarea>
    <div class="seg"><button id="cssClear">Очистить</button></div>`;
  const ta = box.querySelector('#userCssBox');
  ta.value = settings.css;
  let t = null;
  ta.addEventListener('input', () => {
    settings.css = ta.value;
    applyUserCss();
    clearTimeout(t); t = setTimeout(persist, 400);
  });
  const sn = box.querySelector('.css-snips');
  for (const [name, code] of SNIPPETS) {
    const b = document.createElement('button');
    b.textContent = '+ ' + name;
    b.onclick = () => { ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + code + '\n'; ta.dispatchEvent(new Event('input')); };
    sn.appendChild(b);
  }
  box.querySelector('#cssClear').onclick = () => { ta.value = ''; ta.dispatchEvent(new Event('input')); };
}

// ===================== Свои стили (пресеты пользователя) =====================
function snapshotStyle(name) {
  return {
    id: 's' + Date.now().toString(36), name,
    custom: clone(cs()), layout: clone(settings.layout), css: settings.css,
    theme: settings.theme === 'custom' ? 'spectrum' : settings.theme,
    glass: settings.glass, blur: settings.blur, dim: settings.dim, spectrum: settings.spectrum,
  };
}

function applyStyle(p) {
  setAllCustom(clone(p.custom || {}));
  settings.layout = clone(p.layout || {});
  settings.css = p.css || '';
  if (p.theme) settings.theme = p.theme;
  for (const k of ['glass', 'blur', 'dim', 'spectrum']) if (p[k] !== undefined) settings[k] = p[k];
  saveSettings();
  applyUserCss(); applyLayout(); renderCustom();
}

function renderMyStyles(box) {
  box.innerHTML = `
    <div class="my-add"><input id="myName" placeholder="Название стиля" maxlength="30" aria-label="Название стиля"><button id="mySave" class="primary small">Сохранить текущий</button></div>
    <div id="myList"></div>`;
  const list = box.querySelector('#myList');
  const draw = () => {
    list.innerHTML = '';
    if (!settings.userPresets.length) list.innerHTML = '<div class="muted my-empty">Пока пусто. Настрой всё как нравится и сохрани.</div>';
    for (const p of settings.userPresets) {
      const row = document.createElement('div');
      row.className = 'my-row';
      row.innerHTML = `<span class="my-name"></span><button class="mini">Применить</button><button class="mini">Копировать</button><button class="mini">✕</button>`;
      row.querySelector('.my-name').textContent = p.name;
      const [apply, copy, del] = row.querySelectorAll('button');
      apply.onclick = () => { applyStyle(p); toast(`Стиль «${p.name}» применён`); };
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(JSON.stringify({ otto: 2, preset: p })); toast('Стиль скопирован. Другу достаточно нажать «Вставить» в «Копии настроек».', 4500); }
        catch { toast('Не удалось скопировать'); }
      };
      del.onclick = () => { settings.userPresets = settings.userPresets.filter((x) => x.id !== p.id); persist(); draw(); };
      list.appendChild(row);
    }
  };
  box.querySelector('#mySave').onclick = () => {
    const name = box.querySelector('#myName').value.trim() || `Стиль ${settings.userPresets.length + 1}`;
    settings.userPresets.push(snapshotStyle(name));
    persist(); box.querySelector('#myName').value = ''; draw();
    toast(`Сохранено: «${name}»`);
  };
  draw();
}

// Перенос настроек буфером обмена (общий + отдельные стили).
ACTIONS.copy = async () => {
  try {
    await navigator.clipboard.writeText(JSON.stringify({ otto: 2, preset: snapshotStyle('Перенос') }));
    toast('Настройки скопированы. Вставь их на другом ПК.');
  } catch { toast('Не удалось скопировать'); }
};
ACTIONS.paste = async () => {
  try {
    const d = JSON.parse(await navigator.clipboard.readText());
    if (d && d.otto === 2 && d.preset) {
      const p = d.preset;
      if (p.name && p.name !== 'Перенос') { settings.userPresets.push({ ...p, id: 's' + Date.now().toString(36) }); persist(); }
      applyStyle(p);
      toast(p.name && p.name !== 'Перенос' ? `Стиль «${p.name}» добавлен и применён` : 'Настройки применены');
    } else if (d && d.otto === 1 && typeof d.custom === 'object') {
      setAllCustom(d.custom);
      for (const k of ['glass', 'blur', 'dim', 'spectrum']) if (d[k] !== undefined) settings[k] = d[k];
      saveSettings(); renderCustom(); toast('Настройки применены');
    } else throw new Error('bad');
  } catch { toast('В буфере нет настроек Music Otto'); }
};
ACTIONS.resetAll = () => {
  setAllCustom({});
  settings.layout = {}; settings.css = ''; settings.keys = {}; settings.customBy = {};
  Object.assign(settings, { glass: false, blur: 22, dim: 50, spectrum: true });
  saveSettings(); applyUserCss(); applyLayout(); renderCustom(); syncGlobalKeys();
  toast('Всё сброшено');
};

// ===================== Конструктор раскладки =====================
const BLOCKS = [
  { id: 'cover', sel: '.side-art', name: 'Обложка' },
  { id: 'title', sel: '.stage-text', name: 'Название песни' },
  { id: 'list', sel: '.lib', name: 'Список песен' },
  { id: 'controls', sel: '.controls', name: 'Кнопки управления' },
  { id: 'seek', sel: '.seek', name: 'Перемотка' },
  { id: 'vol', sel: '.vol', name: 'Громкость' },
  { id: 'next', sel: '#nextUp', name: 'Подпись «Далее»' },
  { id: 'brand', sel: '.brand', name: 'Название приложения' },
  { id: 'tools', sel: '.top-right', name: 'Верхние кнопки' },
];
let editing = false;
let selId = null;
let drag = null;
const L = (id) => (settings.layout[id] = settings.layout[id] || { x: 0, y: 0, s: 1 });
const elOf = (b) => document.querySelector(b.sel);

function applyLayout() {
  for (const b of BLOCKS) {
    const el = elOf(b);
    if (!el) continue;
    el.dataset.lblock = b.id;
    const l = settings.layout[b.id];
    el.style.transform = l && (l.x || l.y || (l.s && l.s !== 1)) ? `translate(${l.x || 0}px, ${l.y || 0}px) scale(${l.s || 1})` : '';
    if (l && l.hide) el.dataset.lhide = '1'; else delete el.dataset.lhide;
    el.toggleAttribute('data-lsel', editing && selId === b.id);
  }
}

function blockAt(target) {
  for (const b of BLOCKS) { const el = elOf(b); if (el && el.contains(target)) return b; }
  return null;
}

let bar = null;
function drawBar() {
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'layoutBar';
    document.body.appendChild(bar);
  }
  const b = BLOCKS.find((x) => x.id === selId);
  bar.innerHTML = `
    <div class="lb-title">Расположение</div>
    <div class="lb-hint">${b ? `Выбрано: <b>${esc(b.name)}</b>` : 'Нажми на блок и двигай. Колесо мыши — размер. Стрелки — точная подстройка.'}</div>
    <div class="lb-btns">
      <button data-a="minus" ${b ? '' : 'disabled'}>−</button><button data-a="plus" ${b ? '' : 'disabled'}>+</button>
      <button data-a="hide" ${b ? '' : 'disabled'}>${b && settings.layout[b.id] && settings.layout[b.id].hide ? 'Показать' : 'Скрыть'}</button>
      <button data-a="reset" ${b ? '' : 'disabled'}>Сбросить блок</button>
      <button data-a="resetAll">Сбросить всё</button>
      <button data-a="done" class="primary small">Готово</button>
    </div>`;
  bar.onclick = (e) => {
    const a = e.target.closest('button')?.dataset.a;
    if (!a) return;
    if (a === 'done') return stopLayoutEdit();
    if (a === 'resetAll') { settings.layout = {}; selId = null; }
    else if (selId) {
      const l = L(selId);
      if (a === 'plus') l.s = Math.min(3, +(l.s * 1.08).toFixed(3));
      else if (a === 'minus') l.s = Math.max(0.3, +(l.s / 1.08).toFixed(3));
      else if (a === 'hide') l.hide = !l.hide;
      else if (a === 'reset') delete settings.layout[selId];
    }
    persist(); applyLayout(); drawBar();
  };
}

function startLayoutEdit() {
  if ($('#player').classList.contains('hidden')) { toast('Редактор открывается на экране плеера'); return; }
  toggleSettings(false); closeMenu();
  editing = true; selId = null;
  document.body.classList.add('layout-edit');
  drawBar(); applyLayout();
}
function stopLayoutEdit() {
  editing = false; drag = null; selId = null;
  document.body.classList.remove('layout-edit');
  if (bar) bar.remove(); bar = null;
  persist(); applyLayout();
}

document.addEventListener('pointerdown', (e) => {
  if (!editing || e.target.closest('#layoutBar')) return;
  const b = blockAt(e.target);
  e.preventDefault(); e.stopPropagation();
  if (!b) { selId = null; applyLayout(); drawBar(); return; }
  selId = b.id;
  const l = L(b.id);
  drag = { id: b.id, x0: e.clientX, y0: e.clientY, ox: l.x || 0, oy: l.y || 0 };
  applyLayout(); drawBar();
}, true);
document.addEventListener('pointermove', (e) => {
  if (!editing || !drag) return;
  const l = L(drag.id);
  let dx = e.clientX - drag.x0;
  let dy = e.clientY - drag.y0;
  if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
  l.x = Math.round(drag.ox + dx);
  l.y = Math.round(drag.oy + dy);
  applyLayout();
}, true);
document.addEventListener('pointerup', () => { if (drag) { drag = null; persist(); } }, true);
document.addEventListener('click', (e) => { if (editing && !e.target.closest('#layoutBar')) { e.preventDefault(); e.stopPropagation(); } }, true);
document.addEventListener('dblclick', (e) => {
  if (!editing) return;
  const b = blockAt(e.target);
  if (b) { delete settings.layout[b.id]; persist(); applyLayout(); }
}, true);
document.addEventListener('wheel', (e) => {
  if (!editing) return;
  const b = blockAt(e.target);
  if (!b) return;
  e.preventDefault();
  selId = b.id;
  const l = L(b.id);
  l.s = Math.max(0.3, Math.min(3, +(l.s * (e.deltaY < 0 ? 1.05 : 1 / 1.05)).toFixed(3)));
  applyLayout(); drawBar(); persist();
}, { capture: true, passive: false });

function renderLayoutBlock(box) {
  box.innerHTML = '<button class="primary small" id="openLayout">Открыть редактор расположения</button><div class="css-help">Двигай блоки мышью по экрану, меняй размер колесом, прячь лишнее. Двойной клик — вернуть блок на место.</div>';
  box.querySelector('#openLayout').onclick = startLayoutEdit;
}

// ===================== Цвета по обложке =====================
let coverColor = null; // { h, s }

function extractCoverColor(img) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 32, 32);
    const d = g.getImageData(0, 0, 32, 32).data;
    const bins = new Array(12).fill(0).map(() => ({ w: 0, hs: 0 }));
    let sat = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i] / 255, gr = d[i + 1] / 255, b = d[i + 2] / 255;
      const mx = Math.max(r, gr, b), mn = Math.min(r, gr, b), l = (mx + mn) / 2;
      const dl = mx - mn;
      if (dl < 0.08 || l < 0.12 || l > 0.92) continue;
      const s = dl / (1 - Math.abs(2 * l - 1));
      let h = mx === r ? ((gr - b) / dl) % 6 : mx === gr ? (b - r) / dl + 2 : (r - gr) / dl + 4;
      h = (h * 60 + 360) % 360;
      const w = s * (1 - Math.abs(2 * l - 1));
      const bin = bins[Math.floor(h / 30) % 12];
      bin.w += w; bin.hs += h * w; sat += w;
    }
    if (sat < 6) return { h: 0, s: 0 };
    let best = bins[0];
    for (const b of bins) if (b.w > best.w) best = b;
    return { h: Math.round(best.hs / best.w), s: 1 };
  } catch { return null; }
}

function smartColors() {
  if (cget('accentMode') !== 'cover' && !cget('bgCover')) return;
  const b = document.body;
  const cv = coverColor;
  if (cget('accentMode') === 'cover' && cv) {
    const sat = cv.s ? cget('accentSat') : 0;
    const col = `hsl(${cv.h}, ${sat}%, ${cget('accentLight')}%)`;
    b.style.setProperty('--accent', col);
    const tmp = document.createElement('i'); tmp.style.color = col; document.body.appendChild(tmp);
    const m = getComputedStyle(tmp).color.match(/\d+/g); tmp.remove();
    if (m) { accentRgb = `${m[0]},${m[1]},${m[2]}`; b.style.setProperty('--accent-rgb', accentRgb); if (cget('specColor') === 'accent') spec.rgb = accentRgb; }
  }
  if (cget('bgCover') && cv && cv.s) b.style.setProperty('--bg', `hsl(${cv.h}, 45%, ${cget('bgCoverL')}%)`);
}

const coverImg = $('#sideCover');
coverImg.addEventListener('load', () => { coverColor = extractCoverColor(coverImg); applyCustom(); });
const _setArt = setArt;
setArt = function (el, src) { if (el === coverImg && !src) coverColor = null; _setArt(el, src); };

// ===================== Горячие клавиши =====================
const KEY_ACTIONS = [
  ['playPause', 'Играть / пауза', 'Space'],
  ['next', 'Следующая песня', 'Ctrl+ArrowRight'],
  ['prev', 'Предыдущая песня', 'Ctrl+ArrowLeft'],
  ['seekFwd', 'Перемотка вперёд', 'ArrowRight'],
  ['seekBack', 'Перемотка назад', 'ArrowLeft'],
  ['volUp', 'Громче', 'ArrowUp'],
  ['volDown', 'Тише', 'ArrowDown'],
  ['mute', 'Без звука', 'KeyM'],
  ['shuffle', 'Перемешать', 'KeyS'],
  ['repeat', 'Повтор', 'KeyR'],
  ['toggleList', 'Список песен', 'KeyL'],
  ['search', 'Поиск', 'Ctrl+KeyF'],
  ['settings', 'Настройки', 'Ctrl+Comma'],
  ['layout', 'Редактор расположения', 'Ctrl+KeyE'],
  ['zen', 'Скрыть интерфейс', 'KeyZ'],
  ['fullscreen', 'Полный экран', 'F11'],
];
const MODS = ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'];
const comboOf = (e) => [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.code].filter(Boolean).join('+');
const bindingOf = (id) => (settings.keys[id] !== undefined ? settings.keys[id] : KEY_ACTIONS.find((a) => a[0] === id)[2]);
const CODE_NAMES = { Space: 'Пробел', ArrowRight: '→', ArrowLeft: '←', ArrowUp: '↑', ArrowDown: '↓', Comma: ',', Period: '.', Escape: 'Esc' };
function prettyCombo(c) {
  if (!c) return 'не задана';
  return c.split('+').map((p) => CODE_NAMES[p] || p.replace(/^Key/, '').replace(/^Digit/, '')).join(' + ');
}

function runKeyAction(id) {
  const step = cget('seekStep');
  switch (id) {
    case 'playPause': togglePlay(); break;
    case 'next': next(false); break;
    case 'prev': prev(); break;
    case 'seekFwd': audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + step); break;
    case 'seekBack': audio.currentTime = Math.max(0, audio.currentTime - step); break;
    case 'volUp': case 'volDown': {
      volume.value = Math.max(0, Math.min(100, Number(volume.value) + (id === 'volUp' ? 1 : -1) * cget('volStep')));
      volume.dispatchEvent(new Event('input'));
      break;
    }
    case 'mute': {
      if (Number(volume.value) > 0) { runKeyAction.last = Number(volume.value); volume.value = 0; } else volume.value = runKeyAction.last || 80;
      volume.dispatchEvent(new Event('input'));
      break;
    }
    case 'shuffle': $('#shuffleBtn').click(); break;
    case 'repeat': $('#repeatBtn').click(); break;
    case 'toggleList': $('#libBtn').click(); break;
    case 'search': $('#search').focus(); break;
    case 'settings': toggleSettings(); break;
    case 'layout': startLayoutEdit(); break;
    case 'zen': document.body.classList.toggle('zen'); break;
    case 'fullscreen': if (hasOtto && window.otto.winSet) window.otto.winSet('fullscreen', 'toggle'); else document.documentElement.requestFullscreen?.().catch(() => {}); break;
    default: break;
  }
}

let capturing = null;
document.addEventListener('keydown', (e) => {
  // 1) запись новой клавиши
  if (capturing) {
    e.preventDefault(); e.stopPropagation();
    if (MODS.includes(e.code)) return;
    const done = capturing; capturing = null;
    if (e.code === 'Escape') { renderKeysList(); return; }
    const combo = e.code === 'Backspace' || e.code === 'Delete' ? '' : comboOf(e);
    if (combo) for (const [id] of KEY_ACTIONS) if (id !== done && bindingOf(id) === combo) settings.keys[id] = '';
    settings.keys[done] = combo;
    persist(); renderKeysList(); syncGlobalKeys();
    return;
  }
  // 2) аварийный сброс своего CSS
  if (e.ctrlKey && e.altKey && e.code === 'Digit0') {
    e.preventDefault(); settings.css = ''; persist(); applyUserCss();
    const ta = $('#userCssBox'); if (ta) ta.value = '';
    toast('Свой CSS отключён'); return;
  }
  // 3) редактор расположения
  if (editing) {
    if (e.code === 'Escape') { e.preventDefault(); stopLayoutEdit(); return; }
    if (selId && e.code.startsWith('Arrow')) {
      e.preventDefault();
      const l = L(selId), n = e.shiftKey ? 10 : 1;
      if (e.code === 'ArrowLeft') l.x -= n; else if (e.code === 'ArrowRight') l.x += n; else if (e.code === 'ArrowUp') l.y -= n; else l.y += n;
      applyLayout(); persist();
    }
    return;
  }
  // 4) обычные горячие клавиши
  if ($('#player').classList.contains('hidden')) return;
  const t = e.target;
  const typing = (t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox') || t.tagName === 'TEXTAREA' || t.isContentEditable;
  if (typing && !(e.ctrlKey || e.altKey)) return;
  if (t.tagName === 'INPUT' && t.type === 'range' && e.code.startsWith('Arrow') && !e.ctrlKey) return;
  const combo = comboOf(e);
  const hit = KEY_ACTIONS.find(([id]) => bindingOf(id) === combo);
  if (!hit) return;
  e.preventDefault();
  runKeyAction(hit[0]);
});

if (hasOtto && window.otto.onKeyAction) window.otto.onKeyAction((id) => runKeyAction(id));

const ACCEL = { Space: 'Space', ArrowRight: 'Right', ArrowLeft: 'Left', ArrowUp: 'Up', ArrowDown: 'Down', Comma: ',', Period: '.', Minus: '-', Equal: '=', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backquote: '`', Backslash: '\\', Enter: 'Return', Tab: 'Tab', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown' };
function toAccel(combo) {
  const parts = combo.split('+');
  const code = parts.pop();
  let key = ACCEL[code];
  if (!key && /^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (!key && /^Digit\d$/.test(code)) key = code.slice(5);
  else if (!key && /^F\d{1,2}$/.test(code)) key = code;
  if (!key) return null;
  return [...parts, key].join('+');
}
function syncGlobalKeys() {
  if (!hasOtto || !window.otto.setGlobalKeys) return;
  const list = [];
  if (cget('globalKeys')) {
    for (const [id] of KEY_ACTIONS) {
      const c = bindingOf(id);
      if (!c || !/(Ctrl|Alt)\+/.test(c)) continue; // без Ctrl/Alt глобально не перехватываем, чтобы не мешать набору текста
      const accel = toAccel(c);
      if (accel) list.push({ accel, action: id });
    }
  }
  window.otto.setGlobalKeys(list);
}

let keysBox = null;
function renderKeysList() {
  if (!keysBox) return;
  keysBox.innerHTML = '';
  for (const [id, name] of KEY_ACTIONS) {
    const row = document.createElement('div');
    row.className = 'key-row';
    const b = document.createElement('button');
    b.className = 'key-btn';
    b.textContent = capturing === id ? 'Нажми клавиши…' : prettyCombo(bindingOf(id));
    b.onclick = () => { capturing = id; renderKeysList(); };
    row.innerHTML = `<span>${esc(name)}</span>`;
    row.appendChild(b);
    keysBox.appendChild(row);
  }
  const reset = document.createElement('button');
  reset.className = 'mini'; reset.textContent = 'Вернуть клавиши по умолчанию';
  reset.onclick = () => { settings.keys = {}; persist(); renderKeysList(); syncGlobalKeys(); };
  keysBox.appendChild(reset);
}
function renderKeysBlock(box) { keysBox = document.createElement('div'); box.appendChild(keysBox); renderKeysList(); }

// ===================== Описание групп в панели настроек =====================
CUSTOM.splice(1, 0,
  { id: 'mystyles', title: 'Мои стили', items: [{ id: '_my', type: 'custom', label: 'Мои стили сохранить стиль', render: renderMyStyles }] },
);
const afterLayout = CUSTOM.findIndex((g) => g.id === 'layout') + 1;
CUSTOM.splice(afterLayout, 0,
  { id: 'arrange', title: 'Раскладка', items: [
    { id: 'stageDir', type: 'seg', label: 'Обложка и название', def: 'row', options: [['row', 'В ряд'], ['row-reverse', 'Наоборот'], ['column', 'Столбиком']] },
    { id: 'stageH', type: 'seg', label: 'По горизонтали', def: 'start', options: [['start', 'Слева'], ['center', 'Центр'], ['end', 'Справа']] },
    { id: 'stageV', type: 'seg', label: 'По вертикали', def: 'auto', options: [['auto', 'Авто'], ['start', 'Сверху'], ['center', 'Центр'], ['end', 'Снизу']] },
    { id: 'showShuffle', type: 'toggle', label: 'Кнопка «Перемешать»', def: true },
    { id: 'showRepeat', type: 'toggle', label: 'Кнопка «Повтор»', def: true },
    { id: '_lay', type: 'custom', label: 'Редактор расположения двигать блоки перетащить размер', render: renderLayoutBlock },
  ] },
  { id: 'smart', title: 'Цвета по обложке', items: [
    { id: 'accentMode', type: 'seg', label: 'Акцент', def: 'fixed', options: [['fixed', 'Свой'], ['cover', 'Из обложки']] },
    { id: 'accentSat', type: 'range', label: 'Насыщенность', min: 30, max: 100, step: 5, def: 80, unit: '%' },
    { id: 'accentLight', type: 'range', label: 'Светлота', min: 45, max: 85, step: 5, def: 68, unit: '%' },
    { id: 'bgCover', type: 'toggle', label: 'Подкрашивать фон под обложку', def: false },
    { id: 'bgCoverL', type: 'range', label: 'Светлота фона', min: 3, max: 16, step: 1, def: 7, unit: '%' },
  ] },
);
const beforeBackup = CUSTOM.findIndex((g) => g.id === 'backup');
CUSTOM.splice(beforeBackup, 0,
  { id: 'keys', title: 'Горячие клавиши', items: [
    { id: 'globalKeys', type: 'toggle', label: 'Работают при свёрнутом окне (с Ctrl или Alt)', def: false },
    { id: 'seekStep', type: 'range', label: 'Шаг перемотки', min: 1, max: 30, step: 1, def: 5, unit: ' с' },
    { id: 'volStep', type: 'range', label: 'Шаг громкости', min: 1, max: 20, step: 1, def: 5, unit: '%' },
    { id: '_keys', type: 'custom', label: 'Горячие клавиши назначить клавиши комбинации', render: renderKeysBlock },
  ] },
  { id: 'css', title: 'Свой CSS', items: [{ id: '_css', type: 'custom', label: 'Свой CSS стили код', render: renderCssEditor }] },
  { id: 'perTheme', title: 'Отдельно для каждой темы', items: [
    { id: '_pt', type: 'custom', label: 'Настройки отдельно для каждой темы', render: renderPerTheme },
  ] },
);

function renderPerTheme(box) {
  box.innerHTML = '<label class="switch"><input type="checkbox" id="ptSwitch"><span class="sw"></span><span>Свои настройки для каждой темы</span></label><div class="css-help">Включено: у «Спектра», «Рисунка» и «Своего фона» будут разные цвета, размеры и спектр. Текущие настройки станут основой для обеих.</div>';
  const cb = box.querySelector('#ptSwitch');
  cb.checked = !!settings.perTheme;
  cb.addEventListener('change', () => {
    if (cb.checked) { settings.customBy = settings.customBy || {}; settings.customBy[settings.theme] = clone(settings.custom); }
    else settings.custom = clone(cs());
    settings.perTheme = cb.checked;
    persist(); applyCustom(); renderCustom();
  });
}

// ===================== Применение =====================
const _applyCustom = applyCustom;
applyCustom = function () {
  _applyCustom();
  const b = document.body;
  const set = (k, v) => b.style.setProperty(k, v);
  b.classList.toggle('stage-col', cget('stageDir') === 'column');
  b.classList.toggle('stage-rev', cget('stageDir') === 'row-reverse');
  for (const v of ['start', 'center', 'end']) b.classList.toggle(`stage-h-${v}`, cget('stageH') === v);
  for (const v of ['start', 'center', 'end']) b.classList.toggle(`stage-v-${v}`, cget('stageV') === v);
  b.classList.toggle('hide-shuffle', !cget('showShuffle'));
  b.classList.toggle('hide-repeat', !cget('showRepeat'));
  set('--ctl', '1');
  smartColors();
  syncGlobalKeys();
};

applyUserCss();
applyLayout();
renderCustom();
applyCustom();
