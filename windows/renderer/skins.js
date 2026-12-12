'use strict';
// Свои ползунки (время, громкость) и кнопки: форма, цвет, толщина, свои картинки. Плюс подсказка для своего CSS.
(function () {
  const COLS = [['accent', 'Как акцент'], ['#ffffff', 'Белый'], ['#cfcfcf', 'Серебро'], ['#ffd166', 'Янтарь'], ['#ff9f6b', 'Закат'], ['#ffadc7', 'Роза'], ['#d2a8ff', 'Сирень'], ['#7ee0ff', 'Лёд'], ['#b7f5a6', 'Мята']];
  const BASES = [['default', 'Обычный'], ['#ffffff33', 'Светлый'], ['#00000099', 'Тёмный'], ['#ffffff', 'Белый'], ['#444444', 'Серый']];
  const THUMBS = [['auto', 'Как было'], ['circle', 'Круг'], ['square', 'Квадрат'], ['bar', 'Палочка'], ['diamond', 'Ромб'], ['none', 'Нет']];
  const ENDS = [['auto', 'Как было'], ['square', 'Прямые'], ['round', 'Круглые']];
  const sl = (p, name) => [
    { id: p + 'Thumb', type: 'seg', label: name + ': бегунок', def: 'auto', options: THUMBS },
    { id: p + 'ThumbSize', type: 'range', label: name + ': размер бегунка', min: 6, max: 32, step: 1, def: 12, unit: 'px' },
    { id: p + 'ThumbAlways', type: 'toggle', label: name + ': бегунок виден всегда', def: false },
    { id: p + 'Track', type: 'range', label: name + ': толщина полоски', min: 2, max: 18, step: 1, def: 4, unit: 'px' },
    { id: p + 'End', type: 'seg', label: name + ': края полоски', def: 'auto', options: ENDS },
    { id: p + 'Fill', type: 'swatch', label: name + ': цвет заполнения', def: 'accent', custom: true, options: COLS },
    { id: p + 'Base', type: 'swatch', label: name + ': цвет основы', def: 'default', custom: true, options: BASES },
  ];
  const IMGS = [['seekThumb', 'Бегунок времени'], ['volThumb', 'Бегунок громкости'], ['play', 'Кнопка «Играть»'], ['pause', 'Кнопка «Пауза»'], ['prev', 'Предыдущий'], ['next', 'Следующий'], ['shuffle', 'Перемешать'], ['repeat', 'Повтор'], ['like', 'Лайк']];

  function renderImages(box) {
    box.innerHTML = '<div class="css-help">Свои картинки (png, jpg, gif, svg…). Лучше с прозрачным фоном.</div>';
    for (const [id, name] of IMGS) {
      const row = document.createElement('div');
      row.className = 'skin-row';
      const p = (settings.skin || {})[id];
      row.innerHTML = `<span class="skin-prev">${p && hasOtto ? `<img src="${esc(window.otto.localUrl(p))}" alt="">` : ''}</span><span class="skin-name">${name}</span>`;
      const pick = document.createElement('button'); pick.textContent = 'Выбрать';
      pick.onclick = async () => {
        if (!hasOtto || !window.otto.chooseImage) { toast('Картинки выбираются в установленной программе'); return; }
        const r = await window.otto.chooseImage('skin');
        if (!r) return;
        if (r.error) { toast(r.error, 5000); return; }
        settings.skin = settings.skin || {};
        if (settings.skin[id]) window.otto.removeFiles([settings.skin[id]]);
        settings.skin[id] = r.path;
        store.set('settings', settings); applyCustom(); renderImages(box);
      };
      row.appendChild(pick);
      if (p) {
        const del = document.createElement('button'); del.textContent = 'Убрать';
        del.onclick = () => {
          if (hasOtto) window.otto.removeFiles([p]);
          delete settings.skin[id];
          store.set('settings', settings); applyCustom(); renderImages(box);
        };
        row.appendChild(del);
      }
      box.appendChild(row);
    }
    const sz = document.createElement('div'); sz.className = 'css-help';
    sz.textContent = 'Размер картинки на кнопках меняется в пункте «Размер картинок на кнопках» выше.';
    box.appendChild(sz);
  }

  const GROUP = { id: 'skins', title: 'Ползунки и кнопки', items: [
    ...sl('seek', 'Время'), ...sl('vol', 'Громкость'),
    { id: 'playShape', type: 'seg', label: 'Форма кнопки «Играть»', def: 'auto', options: [['auto', 'Круг'], ['square', 'Квадрат'], ['soft', 'Скруглённый'], ['none', 'Без фона']] },
    { id: 'btnIcon', type: 'range', label: 'Размер значков кнопок', min: 14, max: 40, step: 1, def: 22, unit: 'px' },
    { id: 'playIcon', type: 'range', label: 'Размер значка «Играть»', min: 16, max: 56, step: 1, def: 28, unit: 'px' },
    { id: 'btnColor', type: 'swatch', label: 'Цвет значков кнопок', def: 'default', custom: true, options: [['default', 'Обычный'], ...COLS] },
    { id: 'imgScale', type: 'range', label: 'Размер картинок на кнопках', min: 30, max: 130, step: 5, def: 70, unit: '%' },
    { id: '_skinImgs', type: 'custom', label: 'Свои картинки бегунок кнопки', render: renderImages },
  ] };
  const at = CUSTOM.findIndex((g) => g.id === 'css');
  CUSTOM.splice(at < 0 ? CUSTOM.length : at, 0, GROUP);

  const style = document.createElement('style');
  style.id = 'skinCss';
  document.head.appendChild(style);
  const q = (u) => `url("${String(u).replace(/["\\\n]/g, '')}")`;
  const colorOf = (v, dflt) => (v === 'accent' ? 'var(--accent)' : v === 'default' ? dflt : v);

  function sliderCss(sel, p) {
    const g = (k) => cget(p + k);
    const out = [];
    const size = g('ThumbSize'), tr = g('Track');
    const shape = g('Thumb');
    const img = (settings.skin || {})[p + 'Thumb'];
    const fill = colorOf(g('Fill'), 'var(--accent)');
    const base = colorOf(g('Base'), 'rgba(255,255,255,.22)');
    const end = g('End');
    let trackRule = '';
    if (tr !== 4) trackRule += `height:${tr}px;`;
    if (end !== 'auto') trackRule += `border-radius:${end === 'round' ? 999 : 0}px;`;
    else if (tr !== 4) trackRule += `border-radius:${Math.min(tr / 2, 9)}px;`;
    if (g('Fill') !== 'accent' || g('Base') !== 'default') trackRule += `background:linear-gradient(90deg,${fill},${fill}) 0/var(--p) 100% no-repeat,${base};`;
    if (trackRule) out.push(`${sel}::-webkit-slider-runnable-track{${trackRule}}`);
    let w = size, h = size, br = '50%', bg = '#fff', extra = '';
    if (shape === 'square') br = '2px';
    else if (shape === 'bar') { w = Math.max(3, Math.round(size / 3)); br = '2px'; }
    else if (shape === 'diamond') { br = '2px'; extra = 'transform:rotate(45deg);'; }
    else if (shape === 'none') { w = 0; h = 0; }
    if (img) { bg = `${q(window.otto.localUrl(img))} center/contain no-repeat`; br = '0'; w = h = size; extra = ''; }
    const changed = shape !== 'auto' || size !== 12 || tr !== 4 || g('ThumbAlways') || img;
    if (changed) {
      const bgv = img ? `background:${bg};` : `background:${bg};`;
      out.push(`${sel}::-webkit-slider-thumb{width:${w}px;height:${h}px;margin-top:${(tr - h) / 2}px;border-radius:${br};${bgv}${extra}${shape === 'none' && !img ? 'box-shadow:none;' : ''}${g('ThumbAlways') ? 'opacity:1;' : ''}}`);
    }
    return out.join('');
  }

  function btnCss() {
    const sk = settings.skin || {};
    const out = [];
    const ico = cget('btnIcon'), pico = cget('playIcon'), col = cget('btnColor'), sc = cget('imgScale');
    if (ico !== 22) out.push(`.controls button.icon:not(.big) svg{width:${ico}px;height:${ico}px}`);
    if (pico !== 28) out.push(`#playBtn svg{width:${pico}px;height:${pico}px}`);
    if (col !== 'default') out.push(`.controls button.icon:not(.big){color:${colorOf(col, '')}}`);
    const shape = cget('playShape');
    if (shape === 'square') out.push('#playBtn{border-radius:6px!important}');
    else if (shape === 'soft') out.push('#playBtn{border-radius:20px!important}');
    else if (shape === 'none') out.push('#playBtn{background:transparent!important;box-shadow:none!important;color:var(--accent)!important}');
    const skin = (sel, file, extra = '') => out.push(`${sel}{background-image:${q(window.otto.localUrl(file))}!important;background-size:${sc}%!important;background-repeat:no-repeat!important;background-position:center!important;${extra}}${sel} svg{visibility:hidden}`);
    if (hasOtto) {
      if (sk.prev) skin('#prevBtn', sk.prev);
      if (sk.next) skin('#nextBtn', sk.next);
      if (sk.shuffle) skin('#shuffleBtn', sk.shuffle);
      if (sk.repeat) skin('#repeatBtn', sk.repeat);
      if (sk.like) skin('#likeBtn', sk.like);
      if (sk.play && sk.pause) {
        skin('body.paused #playBtn', sk.play); skin('body:not(.paused) #playBtn', sk.pause);
      } else if (sk.play) skin('#playBtn', sk.play);
      else if (sk.pause) skin('body:not(.paused) #playBtn', sk.pause);
    }
    return out.join('\n');
  }

  function build() {
    try { style.textContent = sliderCss('#seekBar', 'seek') + sliderCss('#volume', 'vol') + btnCss(); } catch (e) { style.textContent = ''; }
  }
  const _apply = applyCustom;
  applyCustom = function () { _apply(); build(); };

  // Подсказка в редакторе своего CSS
  const _css = renderCssEditor;
  renderCssEditor = function (box) {
    _css(box);
    const help = document.createElement('div');
    help.className = 'css-help';
    help.innerHTML = 'Подсказка, что как называется: <code>#seekBar</code> время, <code>#volume</code> громкость, <code>#playBtn</code> играть, <code>#prevBtn</code> назад, <code>#nextBtn</code> вперёд, <code>#shuffleBtn</code>, <code>#repeatBtn</code>, <code>#likeBtn</code>, <code>.side-title</code> название, <code>.row</code> песня в списке, <code>header.top</code> шапка, <code>footer.bar</code> нижняя панель. Бегунок: <code>#seekBar::-webkit-slider-thumb</code>, полоска: <code>#seekBar::-webkit-slider-runnable-track</code>.';
    box.prepend(help);
  };

  renderCustom();
  applyCustom();
})();
