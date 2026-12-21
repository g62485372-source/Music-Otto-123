'use strict';
// Темы (готовые наборы стиля), анимации интерфейса и живой фон (волны, пыль, сияние, дождь).

// ---------- Темы ----------
const invHex = (h) => '#' + hexToRgb(h).split(',').map((n) => (255 - Number(n)).toString(16).padStart(2, '0')).join('');
const THEME_LIST = [
  ['t_graphite', 'Графит', { accent: '#c9ccd1', bgColor: '#0d0e10', glow: 80, grain: 10 }],
  ['t_midnight', 'Полночь', { accent: '#6ea8ff', bgColor: '#050914', textTone: 'cool', glow: 120, vignette: 30 }],
  ['t_forest', 'Лес', { accent: '#6fe3a0', bgColor: '#04100a', glow: 110, vignette: 25 }],
  ['t_bordeaux', 'Бордо', { accent: '#ff8a9a', bgColor: '#14050a', textTone: 'warm', glow: 110 }],
  ['t_violet', 'Фиолетовая ночь', { accent: '#b794ff', bgColor: '#0b0615', glow: 130, bgAnim: 'aurora' }],
  ['t_cyber', 'Киберпанк', { accent: '#ff2ee6', bgColor: '#07031a', specStyle: 'mirror', glow: 150, scanlines: true, specRound: true }],
  ['t_sunset', 'Закат', { accent: '#ff9a5a', bgColor: '#140805', textTone: 'warm', glow: 130, bgAnim: 'aurora' }],
  ['t_ocean', 'Океан', { accent: '#4dd8ff', bgColor: '#03121a', textTone: 'cool', glow: 120, bgAnim: 'waves' }],
  ['t_mint', 'Мята', { accent: '#9bf5d0', bgColor: '#03140f', glow: 110, bgAnim: 'dust' }],
  ['t_sakura', 'Сакура', { accent: '#ffb7d0', bgColor: '#150811', glow: 110, bgAnim: 'dust' }],
  ['t_terminal', 'Терминал', { font: 'mono', accent: '#39ff6a', bgColor: '#020a03', scanlines: true, specStyle: 'dots', cover: 'sharp', radius: 2, grain: 30 }],
  ['t_amber', 'Янтарь', { font: 'mono', accent: '#ffb000', bgColor: '#0e0900', textTone: 'warm', specStyle: 'line' }],
  ['t_aurora', 'Северное сияние', { accent: '#7dffb3', bgColor: '#020912', glow: 140, bgAnim: 'aurora', bgAnimOpacity: 70 }],
  ['t_rain', 'Дождь', { accent: '#cfd8e3', bgColor: '#06080b', textTone: 'cool', bgAnim: 'rain', vignette: 35 }],
  ['t_paper', 'Бумага (светлая)', { light: true, accent: '#1d1d1f', bgColor: '#f4f1ea' }],
  ['t_milk', 'Молоко (светлая)', { light: true, accent: '#8a5a2b', bgColor: '#f3e9dc' }],
  ['t_ice', 'Лёд (светлая)', { light: true, accent: '#1f6fb2', bgColor: '#e9f3fb' }],
];
const THEME_OPTS = THEME_LIST.map(([k, n, v]) => {
  const p = { ...v };
  if (p.light) { p.lightMode = true; delete p.light; p.accent = invHex(p.accent); p.bgColor = invHex(p.bgColor); }
  return [k, n, p];
});
CUSTOM.find((g) => g.id === 'presets').items.push({ id: '_themes', type: 'actions', label: 'Темы', options: THEME_OPTS, reset: true });

// ---------- Настройки ----------
const sg2 = (id, label, def, options) => ({ id, type: 'seg', label, def, options });
const rg2 = (id, label, min, max, step, def, unit) => ({ id, type: 'range', label, min, max, step, def, unit });
const tg2 = (id, label, def) => ({ id, type: 'toggle', label, def });
const ANIM_GROUPS = [
  { id: 'anim', title: 'Анимации интерфейса', items: [
    rg2('animSpeed', 'Скорость анимаций', 50, 200, 10, 100, '%'),
    sg2('playAnim', 'Нажатие «Играть / пауза»', 'none', [['none', 'Нет'], ['pop', 'Прыжок'], ['ring', 'Круг'], ['pulse', 'Свет']]),
    sg2('iconAnim', 'Смена значка играть/пауза', 'none', [['none', 'Нет'], ['fade', 'Плавно'], ['spin', 'Поворот']]),
    sg2('trackAnim', 'Смена песни', 'none', [['none', 'Нет'], ['fade', 'Плавно'], ['slide', 'Сдвиг'], ['zoom', 'Приближение'], ['flip', 'Переворот']]),
    sg2('btnPress', 'Нажатие кнопок', 'none', [['none', 'Нет'], ['press', 'Вжать'], ['bounce', 'Пружина']]),
    sg2('rowAnim', 'Строки списка под мышью', 'none', [['none', 'Нет'], ['slide', 'Сдвиг'], ['glow', 'Свечение']]),
    tg2('listStagger', 'Список выезжает по очереди', false),
    sg2('menuAnim', 'Открытие меню и настроек', 'none', [['none', 'Нет'], ['pop', 'Всплытие'], ['slide', 'Сдвиг']]),
    sg2('introAnim', 'Появление плеера при запуске', 'none', [['none', 'Нет'], ['fade', 'Плавно'], ['rise', 'Снизу']]),
    tg2('seekThumb', 'Ползунок перемотки всегда виден', false),
    tg2('coverBeat', 'Обложка бьётся в такт басу', false),
    rg2('coverBeatPower', 'Сила биения обложки', 1, 10, 1, 4, ''),
  ] },
  { id: 'fxbg', title: 'Живой фон', items: [
    sg2('bgAnim', 'Анимация фона', 'none', [['none', 'Нет'], ['waves', 'Волны'], ['dust', 'Пыль'], ['aurora', 'Сияние'], ['rain', 'Дождь']]),
    rg2('bgAnimSpeed', 'Скорость', 20, 300, 10, 100, '%'),
    rg2('bgAnimOpacity', 'Яркость', 10, 100, 5, 60, '%'),
    rg2('bgAnimDensity', 'Количество', 20, 200, 10, 100, '%'),
    sg2('bgAnimColor', 'Цвет', 'accent', [['accent', 'Акцент'], ['white', 'Белый'], ['cover', 'Из обложки']]),
    tg2('bgAnimBeat', 'Реагирует на музыку', true),
  ] },
  { id: 'lightmode', title: 'Светлый режим', items: [
    tg2('lightMode', 'Светлый интерфейс (цвета переворачиваются)', false),
  ] },
];
const at = CUSTOM.findIndex((g) => g.id === 'keys');
CUSTOM.splice(at < 0 ? CUSTOM.length : at, 0, ...ANIM_GROUPS);

// ---------- CSS анимаций ----------
const animStyle = document.createElement('style');
animStyle.id = 'animCss';
document.head.appendChild(animStyle);
const KF = `
@keyframes aPop{0%{transform:scale(1)}35%{transform:scale(.82)}70%{transform:scale(1.14)}100%{transform:scale(1)}}
@keyframes aRing{0%{opacity:.7;transform:scale(1)}100%{opacity:0;transform:scale(2.1)}}
@keyframes aPulse{0%{box-shadow:0 0 0 0 rgba(var(--accent-rgb),.55)}100%{box-shadow:0 0 0 34px rgba(var(--accent-rgb),0)}}
@keyframes aFade{from{opacity:0}to{opacity:1}}
@keyframes aSlide{from{opacity:0;transform:translateX(-26px)}to{opacity:1;transform:none}}
@keyframes aZoom{from{opacity:0;transform:scale(.86)}to{opacity:1;transform:none}}
@keyframes aFlip{from{opacity:0;transform:perspective(600px) rotateY(-70deg)}to{opacity:1;transform:none}}
@keyframes aSpin{from{opacity:0;transform:rotate(-120deg) scale(.5)}to{opacity:1;transform:none}}
@keyframes aBounce{0%{transform:scale(1)}30%{transform:scale(.8)}60%{transform:scale(1.15)}80%{transform:scale(.96)}100%{transform:scale(1)}}
@keyframes aMenu{from{opacity:0;transform:translateY(8px) scale(.96)}to{opacity:1;transform:none}}
@keyframes aMenuS{from{opacity:0;transform:translateX(24px)}to{opacity:1;transform:none}}
@keyframes aRise{from{opacity:0;transform:translateY(40px)}to{opacity:1;transform:none}}
@keyframes aRow{from{opacity:0;transform:translateX(30px)}to{opacity:1;transform:none}}`;

function buildAnimCss() {
  const v = cget;
  const d = (ms) => `${Math.round(ms / (v('animSpeed') / 100))}ms`;
  const r = [KF];
  const add = (sel, decl) => r.push(`${sel}{${decl}}`);
  const pa = v('playAnim');
  if (pa === 'pop') add('#playBtn.a-play', `animation:aPop ${d(420)} cubic-bezier(.2,.8,.3,1)`);
  if (pa === 'ring') { add('#playBtn.a-play::after', `content:"";position:absolute;inset:0;border-radius:inherit;border:2px solid var(--accent);animation:aRing ${d(600)} ease-out;pointer-events:none`); }
  if (pa === 'pulse') add('#playBtn.a-play', `animation:aPulse ${d(650)} ease-out`);
  const ia = v('iconAnim');
  if (ia === 'fade') add('#icoPlay:not(.hidden),#icoPause:not(.hidden)', `animation:aFade ${d(250)} ease`);
  if (ia === 'spin') add('#icoPlay:not(.hidden),#icoPause:not(.hidden)', `animation:aSpin ${d(320)} cubic-bezier(.2,.8,.3,1)`);
  const tr = { fade: 'aFade', slide: 'aSlide', zoom: 'aZoom', flip: 'aFlip' }[v('trackAnim')];
  if (tr) { add('.a-track .side-art img,.a-track .stage-text', `animation:${tr} ${d(520)} cubic-bezier(.2,.8,.3,1)`); }
  if (v('btnPress') === 'press') { add('button:not(:disabled):active', 'filter:brightness(.7);transition:filter .06s'); add('button:not(:disabled):active > svg,button:not(:disabled):active > span', 'transform:scale(.84);transition:transform .06s'); }
  if (v('btnPress') === 'bounce') add('button.a-bounce', `animation:aBounce ${d(380)} ease`);
  if (v('rowAnim') === 'slide') add('.row:hover', 'transform:translateX(5px);transition:transform .15s');
  if (v('rowAnim') === 'glow') add('.row:hover', 'box-shadow:0 0 22px rgba(var(--accent-rgb),.28);transition:box-shadow .2s');
  if (v('listStagger')) {
    r.push(`#list.stag .row{animation:aRow ${d(420)} cubic-bezier(.2,.8,.3,1) backwards}`);
    for (let i = 1; i <= 14; i++) r.push(`#list.stag .row:nth-child(${i}){animation-delay:${Math.round((i * 45) / (v('animSpeed') / 100))}ms}`);
  }
  if (v('menuAnim') === 'pop') add('#menu:not(.hidden),.settings:not(.hidden),.modal:not(.hidden) .modal-card', `animation:aMenu ${d(220)} ease-out`);
  if (v('menuAnim') === 'slide') add('#menu:not(.hidden),.settings:not(.hidden),.modal:not(.hidden) .modal-card', `animation:aMenuS ${d(260)} ease-out`);
  const intro = { fade: 'aFade', rise: 'aRise' }[v('introAnim')];
  if (intro) add('body.a-intro header.top,body.a-intro .mid,body.a-intro footer.bar', `animation:${intro} ${d(700)} ease-out backwards`);
  if (v('seekThumb')) add('#seekBar::-webkit-slider-thumb', 'opacity:1 !important;transition:transform .12s');
  if (v('seekThumb')) add('#seekBar:hover::-webkit-slider-thumb', 'transform:scale(1.4)');
  if (v('lightMode')) {
    add('html', 'filter:invert(1) hue-rotate(180deg)');
    add('img,video', 'filter:invert(1) hue-rotate(180deg)');
  }
  return r.join('\n');
}

// ---------- события: нажатия и смена песни ----------
const retrigger = (el, cls) => { if (!el) return; el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };
const playBtn = $('#playBtn');
let animReady = false;
setTimeout(() => { animReady = true; }, 800);
['play', 'pause'].forEach((ev) => audio.addEventListener(ev, () => { if (cget('playAnim') !== 'none' && animReady) retrigger(playBtn, 'a-play'); }));
playBtn.addEventListener('animationend', () => playBtn.classList.remove('a-play'));
document.addEventListener('click', (e) => {
  if (cget('btnPress') !== 'bounce') return;
  const b = e.target.closest('button');
  if (b) { retrigger(b, 'a-bounce'); setTimeout(() => b.classList.remove('a-bounce'), 450); }
}, true);

const _updateNowPlaying = updateNowPlaying;
updateNowPlaying = function (t) {
  _updateNowPlaying(t);
  if (cget('trackAnim') !== 'none' && animReady) {
    const st = document.querySelector('.stage');
    retrigger(st, 'a-track');
    setTimeout(() => st && st.classList.remove('a-track'), 900);
  }
};

let lastStag = 0;
const _renderList = renderList;
renderList = function () {
  _renderList();
  const list = $('#list');
  if (cget('listStagger') && Date.now() - lastStag > 900) {
    lastStag = Date.now();
    retrigger(list, 'stag');
    setTimeout(() => list.classList.remove('stag'), 1200);
  }
};

// ---------- биение обложки ----------
let bassNow = 0;
const bassBuf = { a: null };
function readBass() {
  if (!analyser || audio.paused) { bassNow *= 0.9; return bassNow; }
  if (!bassBuf.a || bassBuf.a.length !== analyser.frequencyBinCount) bassBuf.a = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(bassBuf.a);
  let s = 0;
  for (let i = 0; i < 10; i++) s += bassBuf.a[i];
  const b = s / 10 / 255;
  bassNow = Math.max(b, bassNow * 0.88);
  return bassNow;
}

// ---------- живой фон ----------
const fx = document.createElement('canvas');
fx.id = 'fxCanvas';
const stageBg = document.querySelector('.stage-bg');
stageBg.insertBefore(fx, stageBg.querySelector('.shade'));
const fctx = fx.getContext('2d');
let fxW = 0, fxH = 0, fxRun = false, fxLast = 0, fxT = 0, fxKind = '';
let parts = [];
let fxDraw = 0;
const fxS = {};
window.FX_EXTRA = {};

function fxResize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  fxW = stageBg.clientWidth || window.innerWidth; fxH = stageBg.clientHeight || window.innerHeight;
  fx.width = Math.round(fxW * dpr); fx.height = Math.round(fxH * dpr);
  fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  parts = [];
}
window.addEventListener('resize', fxResize);

function fxColor() {
  const m = cget('bgAnimColor');
  if (m === 'white') return [255, 255, 255];
  if (m === 'cover' && typeof coverColor !== 'undefined' && coverColor && coverColor.s) {
    const tmp = document.createElement('i'); tmp.style.color = `hsl(${coverColor.h},80%,65%)`; document.body.appendChild(tmp);
    const c = getComputedStyle(tmp).color.match(/\d+/g).map(Number); tmp.remove(); return c;
  }
  return String(accentRgb).split(',').map(Number);
}
const toHsl = ([r, g, b]) => {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l * 100];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s * 100, l * 100];
};

function fxFrame(now) {
  if (!fxRun) return;
  requestAnimationFrame(fxFrame);
  if (document.hidden || document.body.classList.contains('settings-open')) { fxLast = now; return; }
  const minGap = cget('bgAnimFps') === 30 ? 31 : 0;
  if (minGap && now - fxDraw < minGap) return;
  fxDraw = now;
  const dt = Math.min(0.05, (now - fxLast) / 1000 || 0.016);
  fxLast = now;
  const kind = cget('bgAnim');
  const bass = cget('bgAnimBeat') ? readBass() : 0;
  const sp = (cget('bgAnimSpeed') / 100) * (audio.paused ? 0.4 : 1);
  const dens = cget('bgAnimDensity') / 100;
  const alpha = cget('bgAnimOpacity') / 100;
  const col = fxColor();
  const rgb = col.join(',');
  fxT += dt * sp;
  fctx.clearRect(0, 0, fxW, fxH);
  fctx.globalCompositeOperation = 'lighter';
  if (kind !== fxKind) { fxKind = kind; parts = []; for (const k in fxS) delete fxS[k]; }

  if (kind === 'waves') {
    const n = Math.max(2, Math.round(6 * dens));
    for (let i = 0; i < n; i++) {
      const base = fxH * (0.3 + 0.6 * (i / n));
      const amp = (14 + i * 4) * (1 + bass * 2.6);
      fctx.beginPath();
      for (let x = 0; x <= fxW; x += 10) {
        const y = base + Math.sin(x / (160 + i * 40) + fxT * (0.8 + i * 0.15) + i) * amp + Math.sin(x / 70 - fxT * 1.3 + i * 2) * amp * 0.35;
        if (x === 0) fctx.moveTo(x, y); else fctx.lineTo(x, y);
      }
      fctx.strokeStyle = `rgba(${rgb},${(0.1 + 0.22 * (i / n)) * alpha * 1.6})`;
      fctx.lineWidth = 1.5 + i * 0.3;
      fctx.stroke();
    }
  } else if (kind === 'dust') {
    const want = Math.round(110 * dens);
    while (parts.length < want) parts.push({ x: Math.random() * fxW, y: Math.random() * fxH, r: 0.6 + Math.random() * 2.2, v: 6 + Math.random() * 22, dx: (Math.random() - 0.5) * 10, ph: Math.random() * 6.28 });
    parts.length = want;
    for (const p of parts) {
      p.y -= p.v * dt * sp * (1 + bass * 3);
      p.x += p.dx * dt * sp + Math.sin(fxT * 0.6 + p.ph) * 0.15;
      if (p.y < -5) { p.y = fxH + 5; p.x = Math.random() * fxW; }
      const tw = 0.55 + 0.45 * Math.sin(fxT * 0.9 + p.ph);
      fctx.beginPath();
      fctx.arc(p.x, p.y, p.r * (1 + bass * 0.6), 0, 6.283);
      fctx.fillStyle = `rgba(${rgb},${(0.3 + 0.5 * tw) * alpha})`;
      fctx.fill();
    }
  } else if (kind === 'aurora') {
    const [h, s, l] = toHsl(col);
    const n = Math.max(2, Math.round(4 * dens));
    const R = Math.min(fxW, fxH) * (0.42 + bass * 0.18);
    for (let i = 0; i < n; i++) {
      const x = fxW * (0.5 + 0.38 * Math.sin(fxT * 0.23 + i * 1.7));
      const y = fxH * (0.5 + 0.3 * Math.cos(fxT * 0.19 + i * 2.3));
      const hh = (h + (i % 2 ? 38 : -30) * (s > 8 ? 1 : 0) + 360) % 360;
      const g = fctx.createRadialGradient(x, y, 0, x, y, R);
      g.addColorStop(0, `hsla(${hh},${Math.max(s, 0)}%,${Math.max(l, 50)}%,${0.3 * alpha})`);
      g.addColorStop(1, `hsla(${hh},${Math.max(s, 0)}%,${Math.max(l, 50)}%,0)`);
      fctx.fillStyle = g;
      fctx.fillRect(0, 0, fxW, fxH);
    }
  } else if (kind === 'rain') {
    const want = Math.round(140 * dens);
    while (parts.length < want) parts.push({ x: Math.random() * (fxW + 200), y: Math.random() * fxH, l: 10 + Math.random() * 18, v: 380 + Math.random() * 520, a: 0.2 + Math.random() * 0.4 });
    parts.length = want;
    fctx.lineWidth = 1;
    for (const p of parts) {
      p.y += p.v * dt * sp * (1 + bass * 1.5);
      p.x -= p.v * dt * sp * 0.12;
      if (p.y > fxH + 20) { p.y = -20; p.x = Math.random() * (fxW + 200); }
      fctx.beginPath();
      fctx.moveTo(p.x, p.y);
      fctx.lineTo(p.x + p.l * 0.12, p.y - p.l);
      fctx.strokeStyle = `rgba(${rgb},${p.a * alpha})`;
      fctx.stroke();
    }
  }
  else if (FX_EXTRA[kind]) FX_EXTRA[kind]({ ctx: fctx, W: fxW, H: fxH, dt, sp, bass, dens, alpha, rgb, col, T: fxT, S: fxS, hsl: toHsl(col) });
  // биение обложки
  if (cget('coverBeat')) {
    const img = document.querySelector('.side-art img');
    if (img) img.style.scale = String(1 + bass * 0.018 * cget('coverBeatPower'));
  }
}

function fxSync() {
  const need = (cget('bgAnim') !== 'none' || cget('coverBeat')) && !document.body.classList.contains('no-anim');
  fx.style.opacity = cget('bgAnim') !== 'none' ? '1' : '0';
  if (!cget('coverBeat')) { const img = document.querySelector('.side-art img'); if (img) img.style.scale = ''; }
  if (need && !fxRun) { fxResize(); fxRun = true; fxLast = performance.now(); requestAnimationFrame(fxFrame); }
  if (!need && fxRun) { fxRun = false; fctx.clearRect(0, 0, fxW, fxH); }
}

// ---------- применение ----------
const _applyCustom3 = applyCustom;
let introDone = false;
applyCustom = function () {
  _applyCustom3();
  animStyle.textContent = buildAnimCss();
  if (cget('introAnim') !== 'none' && !introDone) { introDone = true; document.body.classList.add('a-intro'); setTimeout(() => document.body.classList.remove('a-intro'), 1500); }
  fxSync();
};
renderCustom();
applyCustom();
