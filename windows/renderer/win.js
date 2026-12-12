'use strict';
// Режимы окна: в окне / без рамок / на весь экран / мини. Для режимов без рамки рисуем свои кнопки окна.
(function () {
  const WIN_GROUP = { id: 'winmode', title: 'Режим окна', items: [
    { id: 'winMode', type: 'seg', label: 'Окно', def: 'window', options: [['window', 'В окне'], ['borderless', 'Без рамок'], ['fullscreen', 'На весь экран'], ['mini', 'Мини']] },
    { id: 'rememberWindow', type: 'toggle', label: 'Помнить размер и место окна', def: true },
  ] };
  const wi = CUSTOM.findIndex((g) => g.id === 'window');
  CUSTOM.splice(wi < 0 ? CUSTOM.length : wi, 0, WIN_GROUP);

  const ctl = document.createElement('div');
  ctl.id = 'winCtl';
  ctl.innerHTML = '<button data-a="min" title="Свернуть" aria-label="Свернуть">&#8211;</button><button data-a="max" title="Развернуть" aria-label="Развернуть">&#9633;</button><button data-a="close" title="Закрыть" aria-label="Закрыть">&#10005;</button>';
  document.body.appendChild(ctl);
  ctl.addEventListener('click', (e) => { const a = e.target.closest('button')?.dataset.a; if (a && hasOtto) window.otto.winCtl(a); });

  let ready = false;
  let last = 'window';
  const classes = (s) => {
    document.body.classList.toggle('frameless', !!s.frameless);
    document.body.classList.toggle('mini', s.mode === 'mini');
    document.body.classList.toggle('win-full', s.mode === 'fullscreen');
  };

  const _apply = applyCustom;
  applyCustom = function () {
    _apply();
    if (!ready || !hasOtto) return;
    const m = cget('winMode');
    if (m !== last) { last = m; window.otto.winMode(m); }
    if (window.otto.winRemember) window.otto.winRemember(cget('rememberWindow'));
  };

  if (!hasOtto || !window.otto.winInfo) { ctl.remove(); renderCustom(); return; }
  window.otto.winInfo().then((s) => {
    last = s.mode;
    classes(s);
    // если в настройках записан другой режим (например, после сброса) — приводим окно в соответствие
    ready = true;
    applyCustom();
  });
  window.otto.onWinState((s) => {
    last = s.mode;
    classes(s);
    if (cget('winMode') !== s.mode) { cs().winMode = s.mode; store.set('settings', settings); renderCustom(); }
  });
  renderCustom();
})();
