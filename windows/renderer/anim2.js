'use strict';
// Ещё анимации фона, анимации интерфейса и оформление. Подключается после anim.js.

// ---------- новые анимации фона ----------
const X = window.FX_EXTRA;
const rnd = (a, b) => a + Math.random() * (b - a);

X.space = ({ ctx, W, H, dt, sp, bass, dens, alpha, rgb, S }) => {
  const want = Math.round(160 * dens);
  S.stars = S.stars || [];
  while (S.stars.length < want) S.stars.push({ x: Math.random() * W, y: Math.random() * H, r: rnd(0.4, 1.6), ph: rnd(0, 6.28), v: rnd(2, 10) });
  S.stars.length = want;
  S.tt = (S.tt || 0) + dt;
  for (const p of S.stars) {
    p.x -= p.v * dt * sp; if (p.x < -2) { p.x = W + 2; p.y = Math.random() * H; }
    const tw = 0.5 + 0.5 * Math.sin(S.tt * 1.1 + p.ph);
    ctx.fillStyle = `rgba(255,255,255,${(0.25 + 0.55 * tw) * alpha})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.283); ctx.fill();
  }
  S.meteors = S.meteors || [];
  if (Math.random() < dt * 0.35 * sp * (1 + bass * 3) && S.meteors.length < 4) S.meteors.push({ x: rnd(W * 0.3, W), y: rnd(0, H * 0.5), vx: -rnd(500, 800), vy: rnd(220, 380), life: 0 });
  for (let i = S.meteors.length - 1; i >= 0; i--) {
    const m = S.meteors[i];
    m.x += m.vx * dt; m.y += m.vy * dt; m.life += dt;
    const a = Math.max(0, 1 - m.life / 1.4) * alpha;
    const g = ctx.createLinearGradient(m.x, m.y, m.x - m.vx * 0.12, m.y - m.vy * 0.12);
    g.addColorStop(0, `rgba(${rgb},${a})`); g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.strokeStyle = g; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(m.x, m.y); ctx.lineTo(m.x - m.vx * 0.12, m.y - m.vy * 0.12); ctx.stroke();
    if (m.life > 1.4) S.meteors.splice(i, 1);
  }
};

X.lava = ({ ctx, W, H, dt, sp, bass, dens, alpha, hsl, S }) => {
  const n = Math.max(3, Math.round(7 * dens));
  S.b = S.b || [];
  while (S.b.length < n) S.b.push({ x: Math.random() * W, y: Math.random() * H, vx: rnd(-18, 18), vy: rnd(-26, 26), r: rnd(0.12, 0.26), h: rnd(-26, 26) });
  S.b.length = n;
  const m = Math.min(W, H);
  for (const b of S.b) {
    b.x += b.vx * dt * sp; b.y += b.vy * dt * sp;
    if (b.x < 0 || b.x > W) b.vx *= -1;
    if (b.y < 0 || b.y > H) b.vy *= -1;
    const R = m * b.r * (1 + bass * 0.5);
    const hue = (hsl[0] + (hsl[1] > 8 ? b.h : 0) + 360) % 360;
    const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, R);
    g.addColorStop(0, `hsla(${hue},${hsl[1]}%,${Math.max(hsl[2], 55)}%,${0.55 * alpha})`);
    g.addColorStop(0.65, `hsla(${hue},${hsl[1]}%,${Math.max(hsl[2], 55)}%,${0.18 * alpha})`);
    g.addColorStop(1, `hsla(${hue},${hsl[1]}%,${Math.max(hsl[2], 55)}%,0)`);
    ctx.fillStyle = g; ctx.fillRect(b.x - R, b.y - R, R * 2, R * 2);
  }
};

X.ripples = ({ ctx, W, H, dt, sp, bass, dens, alpha, rgb, S }) => {
  S.r = S.r || []; S.cool = (S.cool || 0) - dt;
  if ((bass > 0.55 && S.cool <= 0) || (S.cool < -2.5 / sp)) { S.r.push({ x: rnd(W * 0.2, W * 0.8), y: rnd(H * 0.25, H * 0.75), t: 0 }); S.cool = 0.35 / Math.max(0.3, dens); }
  for (let i = S.r.length - 1; i >= 0; i--) {
    const p = S.r[i]; p.t += dt * sp;
    const life = p.t / 3.2;
    if (life >= 1) { S.r.splice(i, 1); continue; }
    for (let k = 0; k < 3; k++) {
      const rr = Math.max(0, p.t - k * 0.28) * 150;
      if (rr <= 0) continue;
      ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, 6.283);
      ctx.strokeStyle = `rgba(${rgb},${(1 - life) * 0.4 * alpha * (1 - k * 0.25)})`; ctx.lineWidth = 1.5; ctx.stroke();
    }
  }
};

X.grid = ({ ctx, W, H, T, bass, dens, alpha, rgb }) => {
  const hor = H * 0.52;
  const grad = ctx.createLinearGradient(0, hor, 0, H);
  grad.addColorStop(0, `rgba(${rgb},0)`); grad.addColorStop(1, `rgba(${rgb},${0.22 * alpha})`);
  ctx.strokeStyle = `rgba(${rgb},${0.35 * alpha})`; ctx.lineWidth = 1;
  const cols = Math.round(14 * dens);
  for (let i = -cols; i <= cols; i++) {
    const x0 = W / 2 + i * (W / cols) * 0.18;
    const x1 = W / 2 + i * (W / cols) * 1.5;
    ctx.beginPath(); ctx.moveTo(x0, hor); ctx.lineTo(x1, H); ctx.stroke();
  }
  const rows = 12;
  for (let j = 0; j < rows; j++) {
    const f = ((j + (T * 0.6) % 1) / rows);
    const y = hor + (H - hor) * f * f;
    ctx.strokeStyle = `rgba(${rgb},${(0.1 + f * 0.5) * alpha})`;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }
  ctx.fillStyle = grad; ctx.fillRect(0, hor, W, H - hor);
  const sunR = Math.min(W, H) * (0.16 + bass * 0.04);
  const sg = ctx.createRadialGradient(W / 2, hor - sunR * 0.4, 0, W / 2, hor - sunR * 0.4, sunR);
  sg.addColorStop(0, `rgba(${rgb},${0.5 * alpha})`); sg.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = sg; ctx.fillRect(0, 0, W, hor + 4);
};

X.fireflies = ({ ctx, W, H, dt, sp, bass, dens, alpha, rgb, T, S }) => {
  const want = Math.round(46 * dens);
  S.f = S.f || [];
  while (S.f.length < want) S.f.push({ x: Math.random() * W, y: Math.random() * H, a: rnd(0, 6.28), v: rnd(8, 26), ph: rnd(0, 6.28), r: rnd(1.2, 3) });
  S.f.length = want;
  for (const p of S.f) {
    p.a += rnd(-1, 1) * dt * 1.4; p.x += Math.cos(p.a) * p.v * dt * sp; p.y += Math.sin(p.a) * p.v * dt * sp;
    if (p.x < -10) p.x = W + 10; if (p.x > W + 10) p.x = -10; if (p.y < -10) p.y = H + 10; if (p.y > H + 10) p.y = -10;
    const glow = 0.4 + 0.6 * Math.sin(T * 0.8 + p.ph) ** 2;
    const R = p.r * (6 + bass * 6);
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, R);
    g.addColorStop(0, `rgba(${rgb},${0.7 * glow * alpha})`); g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g; ctx.fillRect(p.x - R, p.y - R, R * 2, R * 2);
  }
};

X.snow = ({ ctx, W, H, dt, sp, bass, dens, alpha, T, S }) => {
  const want = Math.round(130 * dens);
  S.s = S.s || [];
  while (S.s.length < want) S.s.push({ x: Math.random() * W, y: Math.random() * H, r: rnd(0.8, 3), v: rnd(14, 46), ph: rnd(0, 6.28) });
  S.s.length = want;
  for (const p of S.s) {
    p.y += p.v * dt * sp * (1 + bass); p.x += Math.sin(T * 0.7 + p.ph) * 14 * dt;
    if (p.y > H + 5) { p.y = -5; p.x = Math.random() * W; }
    ctx.fillStyle = `rgba(255,255,255,${(0.35 + p.r / 5) * alpha})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.283); ctx.fill();
  }
};

X.matrix = ({ ctx, W, H, dt, sp, bass, dens, alpha, rgb, S }) => {
  const size = 16;
  const cols = Math.floor(W / size);
  S.c = S.c || [];
  while (S.c.length < cols) S.c.push({ y: rnd(-H, 0) / size, v: rnd(5, 14), on: Math.random() < 0.5 * dens });
  S.c.length = cols;
  ctx.font = `${size}px "JetBrains Mono", monospace`;
  const chars = 'アイウエオカキクケコサシスセソ0123456789ABCDEF';
  S.acc = (S.acc || 0) + dt * sp * (1 + bass);
  S.c.forEach((c, i) => {
    if (!c.on) { if (Math.random() < dt * 0.3 * dens) c.on = true; return; }
    c.y += c.v * dt * sp * (1 + bass);
    for (let k = 0; k < 14; k++) {
      const y = (c.y - k) * size;
      if (y < -size || y > H + size) continue;
      const a = (1 - k / 14) * 0.9 * alpha;
      ctx.fillStyle = k === 0 ? `rgba(255,255,255,${a})` : `rgba(${rgb},${a * 0.8})`;
      ctx.fillText(chars[(Math.floor(c.y) * 7 + i * 13 + k * 3) % chars.length], i * size, y);
    }
    if (c.y * size - 14 * size > H) { c.y = rnd(-30, 0); c.on = Math.random() < 0.7 * dens + 0.2; }
  });
};

X.orbits = ({ ctx, W, H, T, bass, dens, alpha, rgb }) => {
  const cx = W / 2, cy = H / 2, m = Math.min(W, H);
  const n = Math.max(3, Math.round(6 * dens));
  for (let i = 0; i < n; i++) {
    const r = m * (0.14 + i * 0.07) * (1 + bass * 0.06 * (n - i) / n);
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.283);
    ctx.strokeStyle = `rgba(${rgb},${(0.1 + 0.18 * (1 - i / n)) * alpha})`; ctx.lineWidth = 1; ctx.stroke();
    const a = T * (0.3 + i * 0.12) * (i % 2 ? -1 : 1) + i;
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    const g = ctx.createRadialGradient(x, y, 0, x, y, 10 + bass * 10);
    g.addColorStop(0, `rgba(${rgb},${0.9 * alpha})`); g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g; ctx.fillRect(x - 20, y - 20, 40, 40);
  }
};

// добавляем кнопки выбора
const bgItem = CUSTOM.find((g) => g.id === 'fxbg').items.find((i) => i.id === 'bgAnim');
bgItem.options.push(['space', 'Космос'], ['lava', 'Лава'], ['ripples', 'Круги'], ['grid', 'Сетка'], ['fireflies', 'Светлячки'], ['snow', 'Снег'], ['matrix', 'Матрица'], ['orbits', 'Орбиты']);
const fxg = CUSTOM.find((g) => g.id === 'fxbg');
fxg.items.push(
  { id: 'bgAnimFps', type: 'seg', label: 'Плавность фона', def: 60, options: [[30, '30 к/с (легче)'], [60, '60 к/с']] },
  { id: 'bgAnimBlur', type: 'range', label: 'Размытие анимации', min: 0, max: 20, step: 1, def: 0, unit: ' px' },
);

// ---------- анимации интерфейса (ещё) ----------
const ag = CUSTOM.find((g) => g.id === 'anim');
ag.items.find((i) => i.id === 'trackAnim').options.push(['blur', 'Из размытия'], ['rise', 'Снизу'], ['type', 'Печать'], ['curtain', 'Шторка']);
ag.items.push(
  { id: 'btnHover', type: 'seg', label: 'Кнопки под мышью', def: 'none', options: [['none', 'Нет'], ['lift', 'Приподнять'], ['grow', 'Увеличить'], ['glow', 'Свечение']] },
  { id: 'coverHover', type: 'seg', label: 'Обложка под мышью', def: 'none', options: [['none', 'Нет'], ['zoom', 'Приближение'], ['tilt', 'Наклон']] },
  { id: 'playBreath', type: 'toggle', label: 'Кнопка «Играть» дышит во время музыки', def: false },
  { id: 'titleShimmer', type: 'toggle', label: 'Блик на названии', def: false },
  { id: 'listFade', type: 'toggle', label: 'Плавные края списка', def: false },
);

// ---------- оформление (ещё) ----------
CUSTOM.splice(CUSTOM.findIndex((g) => g.id === 'keys'), 0, { id: 'deco', title: 'Оформление (ещё)', items: [
  { id: 'pauseDim', type: 'range', label: 'Затемнять фон на паузе', min: 0, max: 80, step: 5, def: 0, unit: '%' },
  { id: 'edgeGlow', type: 'range', label: 'Свечение по краям окна', min: 0, max: 60, step: 5, def: 0, unit: '%' },
  { id: 'titleGradient', type: 'toggle', label: 'Название цветом акцента', def: false },
  { id: 'coverGlow', type: 'range', label: 'Цветное свечение обложки', min: 0, max: 100, step: 5, def: 0, unit: '%' },
  { id: 'listBlur', type: 'range', label: 'Размытие под списком', min: 0, max: 30, step: 2, def: 0, unit: ' px' },
  { id: 'listAlpha', type: 'range', label: 'Прозрачность списка', min: 0, max: 100, step: 5, def: 90, unit: '%' },
] });

function buildAnim2Css() {
  const v = cget;
  const sp = v('animSpeed') / 100;
  const d = (ms) => `${Math.round(ms / sp)}ms`;
  const r = [`
@keyframes aBlur{from{opacity:0;filter:blur(18px)}to{opacity:1;filter:none}}
@keyframes aRise2{from{opacity:0;transform:translateY(28px)}to{opacity:1;transform:none}}
@keyframes aType{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0 0 0 0)}}
@keyframes aCurtain{from{clip-path:inset(0 0 100% 0)}to{clip-path:inset(0 0 0 0)}}
@keyframes aBreath{0%,100%{box-shadow:0 0 22px rgba(var(--accent-rgb),.25)}50%{box-shadow:0 0 56px rgba(var(--accent-rgb),.6)}}
@keyframes aShim{0%,70%{background-position:200% 0}100%{background-position:-100% 0}}`];
  const add = (sel, decl) => r.push(`${sel}{${decl}}`);
  const t = v('trackAnim');
  const map = { blur: 'aBlur', rise: 'aRise2', type: 'aType', curtain: 'aCurtain' }[t];
  if (map) {
    const dur = t === 'type' ? d(900) : d(600);
    const ease = t === 'type' ? 'steps(22)' : 'cubic-bezier(.2,.8,.3,1)';
    add('.a-track .side-art img', `animation:${map === 'aType' ? 'aCurtain' : map} ${d(600)} cubic-bezier(.2,.8,.3,1)`);
    add('.a-track .stage-text', `animation:${map} ${dur} ${ease}`);
  }
  const bh = v('btnHover');
  if (bh === 'lift') add('button.icon:hover:not(.big)', 'transform:translateY(-3px);transition:transform .15s');
  if (bh === 'grow') add('button.icon:hover', 'transform:scale(1.15);transition:transform .15s');
  if (bh === 'glow') add('button.icon:hover', 'filter:drop-shadow(0 0 10px rgba(var(--accent-rgb),.8));transition:filter .2s');
  if (v('coverHover') === 'zoom') add('.side-art img', 'transition:scale .4s ease'), add('.side-art:hover img', 'scale:1.06');
  if (v('coverHover') === 'tilt') add('.side-art', 'transition:transform .3s;perspective:700px'), add('.side-art:hover img', 'transform:rotateY(-12deg) rotateX(6deg);transition:transform .3s');
  if (v('playBreath')) add('body:not(.paused) #playBtn', `animation:aBreath ${Math.round(3200 / sp)}ms ease-in-out infinite`);
  if (v('titleShimmer')) add('.side-title', `background:linear-gradient(100deg,currentColor 40%,rgba(var(--accent-rgb),.5) 50%,currentColor 60%);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;animation:aShim ${Math.round(7000 / sp)}ms ease-in-out infinite`);
  if (v('listFade')) add('#list', '-webkit-mask-image:linear-gradient(transparent 0,#000 24px,#000 calc(100% - 24px),transparent 100%);mask-image:linear-gradient(transparent 0,#000 24px,#000 calc(100% - 24px),transparent 100%)');
  if (v('pauseDim')) add('body.paused .stage-bg', `opacity:${1 - v('pauseDim') / 100};transition:opacity .6s`);
  if (v('edgeGlow')) add('body', `box-shadow:inset 0 0 140px rgba(var(--accent-rgb),${v('edgeGlow') / 100 * 0.5})`);
  if (v('titleGradient') && !v('titleShimmer')) add('.side-title', 'color:var(--accent)');
  if (v('coverGlow')) add('.side-art img', `box-shadow:0 0 80px rgba(var(--accent-rgb),${v('coverGlow') / 100 * 0.7})`);
  if (v('listBlur')) add('.lib', `backdrop-filter:blur(${v('listBlur')}px)`);
  if (v('listAlpha') !== 90) add('body .lib', `background:rgba(10,10,10,${v('listAlpha') / 100}) !important`);
  if (v('bgAnimBlur')) add('#fxCanvas', `filter:blur(${v('bgAnimBlur')}px)`);
  return r.join('\n');
}
const anim2Style = document.createElement('style');
anim2Style.id = 'anim2Css';
document.head.appendChild(anim2Style);

const _applyCustom4 = applyCustom;
applyCustom = function () {
  _applyCustom4();
  anim2Style.textContent = buildAnim2Css();
};

// ---------- ещё темы ----------
const MORE_THEMES = [
  ['t_coffee', 'Кофе', { accent: '#b58a5a', bgColor: '#11100e', textTone: 'warm', glow: 100, vignette: 30, font: 'serif' }],
  ['t_darkmatter', 'Тёмная материя', { accent: '#e78a53', bgColor: '#121113', glow: 110, bgAnim: 'dust' }],
  ['t_nord', 'Nord', { accent: '#88c0d0', bgColor: '#2e3440', textTone: 'cool', glow: 80 }],
  ['t_dracula', 'Dracula', { accent: '#bd93f9', bgColor: '#282a36', glow: 110 }],
  ['t_gruvbox', 'Gruvbox', { accent: '#fabd2f', bgColor: '#282828', textTone: 'warm', glow: 90 }],
  ['t_tokyo', 'Tokyo Night', { accent: '#7aa2f7', bgColor: '#1a1b26', textTone: 'cool', glow: 110, bgAnim: 'space' }],
  ['t_catppuccin', 'Catppuccin', { accent: '#f5c2e7', bgColor: '#1e1e2e', glow: 100 }],
  ['t_rose', 'Rosé Pine', { accent: '#ebbcba', bgColor: '#191724', textTone: 'warm', glow: 100 }],
  ['t_synth', 'Синтвейв', { accent: '#ff4fd8', bgColor: '#12002b', glow: 150, bgAnim: 'grid', specStyle: 'mirror', specRound: true }],
  ['t_matrix', 'Матрица', { font: 'mono', accent: '#33ff66', bgColor: '#000a02', bgAnim: 'matrix', scanlines: true, cover: 'sharp', radius: 2 }],
  ['t_space', 'Космос', { accent: '#9db8ff', bgColor: '#02030a', textTone: 'cool', bgAnim: 'space', glow: 120 }],
  ['t_lava', 'Лава-лампа', { accent: '#ff7a59', bgColor: '#12050a', bgAnim: 'lava', bgAnimOpacity: 70, glow: 130 }],
  ['t_snow', 'Снегопад', { accent: '#e8f1ff', bgColor: '#05080f', textTone: 'cool', bgAnim: 'snow', vignette: 30 }],
  ['t_fire', 'Светлячки', { accent: '#ffe27a', bgColor: '#040807', bgAnim: 'fireflies', glow: 130, vignette: 40 }],
  ['t_water', 'Круги на воде', { accent: '#5fd1ff', bgColor: '#030e16', textTone: 'cool', bgAnim: 'ripples', glow: 110 }],
  ['t_orbit', 'Орбиты', { accent: '#c8d3ff', bgColor: '#05060d', bgAnim: 'orbits', coverBeat: true, glow: 120 }],
  ['t_sepia', 'Старое кино', { accent: '#d9b98a', bgColor: '#120e0a', textTone: 'warm', coverFilter: 'sepia', grain: 40, vignette: 60, font: 'serif' }],
  ['t_light_mint', 'Свежесть (светлая)', { lightMode: true, accent: '#1f8a6a', bgColor: '#e8f6ef', inv: true }],
  ['t_light_rose', 'Пудра (светлая)', { lightMode: true, accent: '#b04a6a', bgColor: '#fbeef1', inv: true }],
];
const tItem = CUSTOM.find((g) => g.id === 'presets').items.find((i) => i.id === '_themes');
for (const [k, n, v] of MORE_THEMES) {
  const p = { ...v };
  if (p.inv) { delete p.inv; p.accent = invHex(p.accent); p.bgColor = invHex(p.bgColor); }
  tItem.options.push([k, n, p]);
}
renderCustom();
applyCustom();
