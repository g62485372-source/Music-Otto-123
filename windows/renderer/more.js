'use strict';
// Ещё ~37 настроек: текст, список, кнопки, обложка, шапка, поведение, эффекты.
// Правила CSS создаются только для значений, отличных от умолчаний, поэтому внешний вид по умолчанию не меняется.
const moreStyle = document.createElement('style');
moreStyle.id = 'moreCss';
document.head.appendChild(moreStyle);

const sg = (id, label, def, options) => ({ id, type: 'seg', label, def, options });
const rg = (id, label, min, max, step, def, unit) => ({ id, type: 'range', label, min, max, step, def, unit });
const tg = (id, label, def) => ({ id, type: 'toggle', label, def });

const MORE_GROUPS = [
  { id: 'typo', title: 'Текст и надписи', items: [
    sg('titleCase', 'Название песни', 'normal', [['normal', 'Обычное'], ['upper', 'КАПС'], ['lower', 'строчные']]),
    rg('titleSpacing', 'Разрядка названия', -2, 12, 1, 0, ' px'),
    tg('titleItalic', 'Название курсивом', false),
    rg('artistScale', 'Размер исполнителя', 70, 160, 5, 100, '%'),
    rg('listFont', 'Размер текста в списке', 80, 130, 5, 100, '%'),
    rg('textShadow', 'Тень под текстом', 0, 100, 5, 0, '%'),
    rg('softText', 'Яркость подписей', 40, 100, 5, 100, '%'),
    sg('timeMode', 'Время справа от перемотки', 'total', [['total', 'Длина'], ['left', 'Осталось']]),
  ] },
  { id: 'list2', title: 'Список песен', items: [
    sg('rowRadius', 'Скругление строк', 'auto', [['auto', 'Как есть'], ['sharp', 'Острые'], ['soft', 'Мягкие'], ['pill', 'Круглые']]),
    sg('rowHover', 'Подсветка под мышью', 'auto', [['auto', 'Как есть'], ['none', 'Нет'], ['strong', 'Сильная']]),
    tg('rowDivider', 'Линии между песнями', false),
    tg('hideThumb', 'Без маленьких обложек', false),
    sg('activeStyle', 'Играющая песня', 'auto', [['auto', 'Как есть'], ['line', 'Полоска'], ['solid', 'Заливка']]),
    rg('listGap', 'Промежуток между строками', 0, 12, 1, 0, ' px'),
  ] },
  { id: 'ctl', title: 'Кнопки управления', items: [
    rg('playScale', 'Размер «Играть»', 70, 160, 5, 100, '%'),
    rg('btnScale', 'Размер остальных кнопок', 70, 160, 5, 100, '%'),
    sg('playShape', 'Форма «Играть»', 'auto', [['auto', 'Круг'], ['rounded', 'Скруглённая'], ['square', 'Квадрат']]),
    sg('playStyle', 'Вид «Играть»', 'filled', [['filled', 'Залитая'], ['outline', 'Контур']]),
    sg('ctlGap', 'Расстояние между кнопками', 'auto', [['tight', 'Тесно'], ['auto', 'Как есть'], ['wide', 'Широко']]),
    sg('seekHeight', 'Полоса перемотки', 'auto', [['thin', 'Тонкая'], ['auto', 'Как есть'], ['thick', 'Толстая']]),
    sg('volWidth', 'Полоса громкости', 'auto', [['short', 'Короткая'], ['auto', 'Как есть'], ['long', 'Длинная']]),
  ] },
  { id: 'cover2', title: 'Обложка (ещё)', items: [
    rg('coverShadow', 'Тень обложки', 0, 100, 5, 0, '%'),
    tg('coverBorder', 'Рамка вокруг обложки', false),
    rg('coverTilt', 'Наклон обложки', -10, 10, 1, 0, '°'),
    sg('coverFilter', 'Цвет обложки', 'none', [['none', 'Как есть'], ['gray', 'Серая'], ['sepia', 'Сепия']]),
    rg('coverOpacity', 'Прозрачность обложки', 30, 100, 5, 100, '%'),
    tg('coverSpin', 'Вращать обложку при игре', false),
  ] },
  { id: 'head', title: 'Шапка', items: [
    sg('headerSize', 'Размер шапки', 'auto', [['compact', 'Компактная'], ['auto', 'Как есть']]),
    sg('searchWidth', 'Ширина поиска', 'auto', [['narrow', 'Узкий'], ['auto', 'Как есть'], ['wide', 'Широкий']]),
    tg('hideSearch', 'Спрятать поиск', false),
    tg('headerLine', 'Линия под шапкой', false),
  ] },
  { id: 'behav', title: 'Поведение', items: [
    tg('rememberPos', 'Помнить песню и место после запуска', true),
    tg('scrollToPlaying', 'Прокручивать список к играющей', false),
    tg('wheelVol', 'Громкость колесом мыши', false),
    tg('pauseOnHide', 'Пауза, когда окно свёрнуто', false),
    tg('hideCursor', 'Прятать курсор, если не двигаешь', false),
  ] },
  { id: 'fx', title: 'Эффекты', items: [
    tg('scanlines', 'Строчки, как на старом экране', false),
    sg('tint', 'Оттенок всего окна', 'none', [['none', 'Нет'], ['cool', 'Холодный'], ['warm', 'Тёплый'], ['green', 'Зелёный']]),
    rg('imgBlur', 'Размытие обложки', 0, 20, 1, 0, ' px'),
  ] },
];
const keysAt = CUSTOM.findIndex((g) => g.id === 'keys');
CUSTOM.splice(keysAt < 0 ? CUSTOM.length : keysAt, 0, ...MORE_GROUPS);

function buildMoreCss() {
  const v = cget;
  const r = [];
  const add = (sel, decl) => r.push(`${sel}{${decl}}`);
  if (v('titleCase') === 'upper') add('.side-title', 'text-transform:uppercase');
  if (v('titleCase') === 'lower') add('.side-title', 'text-transform:lowercase');
  if (v('titleSpacing')) add('.side-title', `letter-spacing:${v('titleSpacing')}px`);
  if (v('titleItalic')) add('.side-title', 'font-style:italic');
  if (v('artistScale') !== 100) add('#sideArtist', `zoom:${v('artistScale') / 100}`);
  if (v('listFont') !== 100) add('.row', `zoom:${v('listFont') / 100}`);
  if (v('textShadow')) add('.side-title,.side-line', `text-shadow:0 2px 18px rgba(0,0,0,${v('textShadow') / 100})`);
  if (v('softText') !== 100) add('.row .ra,.side-line,.row .dur,#nextUp', `opacity:${v('softText') / 100}`);
  const rad = { sharp: '0', soft: '10px', pill: '22px' }[v('rowRadius')];
  if (rad) add('.row', `border-radius:${rad}`);
  if (v('rowHover') === 'none') add('.row:hover:not(.playing)', 'background:transparent !important');
  if (v('rowHover') === 'strong') add('.row:hover', 'background:rgba(255,255,255,.16) !important');
  if (v('rowDivider')) add('.row', 'border-bottom:1px solid rgba(255,255,255,.08)');
  if (v('hideThumb')) { add('.row .thumb', 'display:none'); add('.row', 'grid-template-columns:30px minmax(0,1fr) 62px 30px !important'); }
  if (v('activeStyle') === 'line') add('.row.playing', 'background:transparent !important;box-shadow:inset 3px 0 0 var(--accent)');
  if (v('activeStyle') === 'solid') add('.row.playing', 'background:rgba(var(--accent-rgb),.22) !important');
  if (v('listGap')) add('.row', `margin-bottom:${v('listGap')}px`);
  if (v('playScale') !== 100) add('#playBtn', `zoom:${v('playScale') / 100}`);
  if (v('btnScale') !== 100) add('.controls .icon:not(.big)', `zoom:${v('btnScale') / 100}`);
  if (v('playShape') === 'rounded') add('#playBtn', 'border-radius:20px !important');
  if (v('playShape') === 'square') add('#playBtn', 'border-radius:4px !important');
  if (v('playStyle') === 'outline') add('#playBtn', 'background:transparent !important;border:2px solid var(--accent) !important;color:var(--accent) !important');
  const gap = { tight: '4px', wide: '30px' }[v('ctlGap')];
  if (gap) add('.controls', `gap:${gap} !important`);
  const sh = { thin: '.55', thick: '1.9' }[v('seekHeight')];
  if (sh) add('#seekBar', `transform:scaleY(${sh})`);
  const vw = { short: '64px', long: '190px' }[v('volWidth')];
  if (vw) add('.vol input', `width:${vw} !important`);
  if (v('coverShadow')) add('.side-art', `filter:drop-shadow(0 24px 44px rgba(0,0,0,${v('coverShadow') / 100}))`);
  if (v('coverBorder')) add('.side-art img', 'outline:1px solid rgba(255,255,255,.3);outline-offset:-1px');
  if (v('coverTilt')) add('.side-art img', `transform:rotate(${v('coverTilt')}deg)`);
  const cf = { gray: 'grayscale(1)', sepia: 'sepia(.85)' }[v('coverFilter')];
  const blur = v('imgBlur') ? `blur(${v('imgBlur')}px)` : '';
  if (cf || blur) add('.side-art img', `filter:${[cf, blur].filter(Boolean).join(' ')}`);
  if (v('coverOpacity') !== 100) add('.side-art img', `opacity:${v('coverOpacity') / 100}`);
  if (v('coverSpin')) { add('body:not(.paused) .side-art img', 'animation:ottoSpin 28s linear infinite'); r.push('@keyframes ottoSpin{to{transform:rotate(360deg)}}'); }
  if (v('headerSize') === 'compact') add('header.top', 'zoom:.85');
  const sw = { narrow: '150px', wide: '380px' }[v('searchWidth')];
  if (sw) add('.searchbox', `width:${sw} !important;flex:0 0 auto`);
  if (v('hideSearch')) add('.searchbox', 'display:none !important');
  if (v('headerLine')) add('header.top', 'border-bottom:1px solid rgba(255,255,255,.12)');
  if (v('scanlines')) add('body::after', 'content:"";position:fixed;inset:0;pointer-events:none;z-index:50;background:repeating-linear-gradient(0deg,rgba(0,0,0,.18) 0 1px,transparent 1px 3px)');
  const tint = { cool: '60,110,255', warm: '255,150,60', green: '60,255,140' }[v('tint')];
  if (tint) add('body::before', `content:"";position:fixed;inset:0;pointer-events:none;z-index:49;background:rgba(${tint},.14);mix-blend-mode:soft-light`);
  return r.join('\n');
}

// --- поведение через JS ---
let idleTimer = null;
document.addEventListener('mousemove', () => {
  document.body.classList.remove('idle-cursor');
  clearTimeout(idleTimer);
  if (cget('hideCursor')) idleTimer = setTimeout(() => document.body.classList.add('idle-cursor'), 3000);
});
document.addEventListener('wheel', (e) => {
  if (!cget('wheelVol') || e.ctrlKey) return;
  if (!e.target.closest('footer.bar, .side-art, .stage')) return;
  volume.value = Math.max(0, Math.min(100, Number(volume.value) + (e.deltaY < 0 ? 5 : -5)));
  volume.dispatchEvent(new Event('input'));
}, { passive: true });
document.addEventListener('visibilitychange', () => { if (document.hidden && cget('pauseOnHide') && !audio.paused) userPause(); });

function updateTimeMode() {
  if (cget('timeMode') !== 'left') return;
  if (isFinite(audio.duration) && audio.duration > 0) $('#dur').textContent = '-' + fmt(Math.max(0, audio.duration - audio.currentTime));
}
audio.addEventListener('timeupdate', updateTimeMode);

const _markPlaying = markPlaying;
markPlaying = function () {
  _markPlaying();
  if (cget('scrollToPlaying')) { const el = document.querySelector('.row.playing'); if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
};

const _applyCustom2 = applyCustom;
applyCustom = function () {
  _applyCustom2();
  moreStyle.textContent = buildMoreCss();
  if (cget('timeMode') !== 'left' && isFinite(audio.duration)) $('#dur').textContent = fmt(audio.duration);
  if (!cget('hideCursor')) document.body.classList.remove('idle-cursor');
};
renderCustom();
applyCustom();
