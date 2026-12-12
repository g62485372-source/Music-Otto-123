'use strict';
// 0.15.0: тексты песен (lrclib.net), таймер сна, ещё пресеты эквалайзера.
(function () {
  const esc2 = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- настройки ----------
  const eqG = CUSTOM.find((g) => g.id === 'eq');
  const eqIt = eqG.items.find((i) => i.id === '_eq');
  eqIt.options.push(
    ['night', 'Ночь', { eqBass: -3, eqMid: 1, eqTreble: -3 }], ['rock', 'Рок', { eqBass: 4, eqMid: -2, eqTreble: 4 }],
    ['pop', 'Поп', { eqBass: 2, eqMid: 2, eqTreble: 2 }], ['club', 'Клуб', { eqBass: 6, eqMid: -3, eqTreble: 5 }],
    ['acoustic', 'Акустика', { eqBass: 1, eqMid: 2, eqTreble: 3 }], ['loud', 'Громко', { eqBass: 5, eqMid: 0, eqTreble: 5 }],
  );
  CUSTOM.splice(CUSTOM.findIndex((g) => g.id === 'css'), 0,
    { id: 'lyrics', title: 'Тексты песен', items: [
      { id: 'lyricsOn', type: 'toggle', label: 'Кнопка «Текст» у плеера', def: true },
      { id: 'lyricsSize', type: 'range', label: 'Размер текста', min: 14, max: 44, step: 1, def: 24, unit: ' px' },
      { id: 'lyricsAlign', type: 'seg', label: 'Выравнивание', def: 'left', options: [['left', 'Слева'], ['center', 'По центру']] },
      { id: 'lyricsDim', type: 'range', label: 'Яркость остальных строк', min: 10, max: 80, step: 5, def: 35, unit: '%' },
    ] },
    { id: 'sleep', title: 'Таймер сна', items: [
      { id: '_sleep', type: 'actions', label: 'Выключить музыку через', options: [
        ['s15', '15 мин', 'sleep15'], ['s30', '30 мин', 'sleep30'], ['s45', '45 мин', 'sleep45'], ['s60', '60 мин', 'sleep60'], ['send', 'После этой песни', 'sleepEnd'], ['soff', 'Отменить', 'sleepOff']] },
      { id: 'sleepFade', type: 'range', label: 'Плавное затихание', min: 0, max: 60, step: 5, def: 15, unit: ' с' },
    ] },
  );

  // ---------- таймер сна ----------
  let sleepAt = 0, sleepEnd = false, tick = null;
  const chip = document.createElement('button');
  chip.id = 'sleepChip'; chip.className = 'ghost hidden'; chip.title = 'Таймер сна. Нажми, чтобы отменить';
  $('#count').after(chip);
  const baseVol = () => Number($('#volume').value) / 100;
  function sleepStop(restore = true) {
    sleepAt = 0; sleepEnd = false; clearInterval(tick); tick = null; chip.classList.add('hidden');
    if (restore) audio.volume = baseVol();
  }
  function sleepStart(min) {
    sleepStop(); sleepAt = Date.now() + min * 60000; tick = setInterval(sleepTick, 500); sleepTick();
    toast(`Музыка выключится через ${min} мин`);
  }
  function sleepTick() {
    if (!sleepAt && !sleepEnd) return;
    if (sleepEnd) { chip.classList.remove('hidden'); chip.textContent = '☾ до конца песни'; return; }
    const left = (sleepAt - Date.now()) / 1000;
    chip.classList.remove('hidden');
    chip.textContent = `☾ ${Math.floor(left / 60)}:${String(Math.max(0, Math.floor(left % 60))).padStart(2, '0')}`;
    const fade = cget('sleepFade');
    if (fade > 0 && left < fade) audio.volume = Math.max(0, baseVol() * (left / fade));
    if (left <= 0) { sleepStop(false); audio.pause(); audio.volume = baseVol(); toast('Спокойной ночи'); }
  }
  audio.addEventListener('timeupdate', () => {
    if (sleepEnd && audio.duration && audio.duration - audio.currentTime < 0.5) { sleepStop(); audio.pause(); toast('Спокойной ночи'); }
  });
  chip.onclick = () => { sleepStop(); toast('Таймер сна отменён'); };
  Object.assign(ACTIONS, {
    sleep15() { sleepStart(15); }, sleep30() { sleepStart(30); }, sleep45() { sleepStart(45); }, sleep60() { sleepStart(60); },
    sleepEnd() { sleepStop(); sleepEnd = true; tick = setInterval(sleepTick, 1000); sleepTick(); toast('Остановлюсь после этой песни'); },
    sleepOff() { sleepStop(); toast('Таймер сна выключен'); },
  });

  // ---------- тексты ----------
  const btn = document.createElement('button');
  btn.id = 'lyricsBtn'; btn.className = 'icon'; btn.title = 'Текст песни'; btn.setAttribute('aria-label', 'Текст песни');
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 11h16M4 16h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  ($('#likeBtn') || $('#repeatBtn')).after(btn);
  const box = document.createElement('div');
  box.id = 'lyricsBox'; box.className = 'hidden';
  $('.lib').appendChild(box);

  let lines = [], plain = '', idx = -1, loadKey = '', timer = null;
  const parse = (txt) => {
    const out = [];
    for (const ln of String(txt || '').split(/\r?\n/)) {
      const st = [...ln.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      const text = ln.replace(/\[[^\]]*\]/g, '').trim();
      for (const m of st) out.push({ t: +m[1] * 60 + +m[2], text });
    }
    return out.sort((a, b) => a.t - b.t);
  };
  const say = (msg) => { box.innerHTML = `<div class="ly-note">${esc2(msg)}</div>`; lines = []; plain = ''; };
  function draw() {
    if (lines.length) {
      box.innerHTML = lines.map((l, i) => `<div class="ly" data-i="${i}">${esc2(l.text) || '♪'}</div>`).join('');
    } else if (plain) {
      box.innerHTML = `<div class="ly-plain">${esc2(plain).replace(/\n/g, '<br>')}</div>`;
    }
    idx = -1; follow(true);
  }
  function follow(force) {
    if (!lines.length) return;
    const t = audio.currentTime + 0.15;
    let i = lines.findIndex((l) => l.t > t) - 1;
    if (i === -2) i = lines.length - 1;
    if (i === idx && !force) return;
    idx = i;
    box.querySelectorAll('.ly.on').forEach((e) => e.classList.remove('on'));
    const el = box.querySelector(`.ly[data-i="${i}"]`);
    if (el) { el.classList.add('on'); el.scrollIntoView({ block: 'center', behavior: force ? 'auto' : 'smooth' }); }
  }
  async function load() {
    const t = currentTrack();
    if (!t) { say('Выбери песню'); return; }
    const key = t.key;
    if (key === loadKey && (lines.length || plain)) return;
    loadKey = key; say('Ищу текст…');
    if (!hasOtto || !window.otto.getLyrics) { say('Тексты работают в установленной программе'); return; }
    const r = await window.otto.getLyrics({ title: t.title, artist: t.artist, duration: t.duration / 1000 });
    const cur = currentTrack();
    if (!cur || cur.key !== key) return;
    if (r && r.error) { loadKey = ''; say(r.error); return; }
    lines = parse(r && r.synced); plain = (r && r.plain) || '';
    if (!lines.length && !plain) { say('Текст не найден'); loadKey = key; return; }
    draw();
  }
  function setOn(on) {
    document.body.classList.toggle('lyrics-on', on);
    box.classList.toggle('hidden', !on);
    btn.classList.toggle('on', on);
    clearInterval(timer);
    if (on) { load(); timer = setInterval(() => follow(false), 250); }
  }
  btn.onclick = () => setOn(!document.body.classList.contains('lyrics-on'));
  box.addEventListener('click', (e) => {
    const l = e.target.closest('.ly');
    if (l && lines[+l.dataset.i]) { audio.currentTime = lines[+l.dataset.i].t; follow(true); }
  });
  const _unp = updateNowPlaying;
  updateNowPlaying = function (t) {
    _unp(t);
    if (document.body.classList.contains('lyrics-on')) { loadKey = ''; load(); }
  };

  const css = document.createElement('style');
  document.head.appendChild(css);
  const _ap = applyCustom;
  applyCustom = function () {
    _ap();
    btn.style.display = cget('lyricsOn') ? '' : 'none';
    if (!cget('lyricsOn') && document.body.classList.contains('lyrics-on')) setOn(false);
    css.textContent = `#lyricsBox{--lys:${cget('lyricsSize')}px;text-align:${cget('lyricsAlign')}}#lyricsBox .ly{opacity:${cget('lyricsDim') / 100}}#lyricsBox .ly.on{opacity:1}`;
  };
  renderCustom(); applyCustom();
})();
