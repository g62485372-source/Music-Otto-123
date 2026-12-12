'use strict';
// Запоминание места воспроизведения: после запуска плеер показывает последнюю песню на том же моменте (на паузе).
(function () {
  let lastSave = 0;
  const save = () => {
    const t = currentTrack();
    if (!t || !audio.getAttribute('src') || !isFinite(audio.currentTime)) return;
    store.set('lastPos', { key: t.key, pos: Math.floor(audio.currentTime) });
  };
  audio.addEventListener('timeupdate', () => { const n = Date.now(); if (n - lastSave > 3000) { lastSave = n; save(); } });
  audio.addEventListener('pause', save);
  window.addEventListener('beforeunload', save);

  let tries = 0;
  const timer = setInterval(() => {
    if (audio.getAttribute('src') || ++tries > 60) { clearInterval(timer); return; }
    if (!tracks.length || $('#player').classList.contains('hidden')) return;
    const saved = cget('rememberPos') ? store.get('lastPos', null) : null;
    if (!saved) { clearInterval(timer); return; }
    const i = tracks.findIndex((t) => t.key === saved.key);
    if (i < 0) return;
    const t = tracks[i];
    if (!canPlay(t)) return;
    clearInterval(timer);
    queue = view.slice();
    qi = queue.findIndex((x) => x.key === t.key);
    if (qi < 0) { queue = tracks.slice(); qi = i; }
    history = [];
    wantPlay = false;
    if (t.local && hasOtto) { playingLocal = true; audio.src = window.otto.localUrl(t.local); }
    else { playingLocal = false; audio.src = url(`/api/tracks/${t.id}/stream`); }
    audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = saved.pos || 0; } catch { /* ignore */ } }, { once: true });
    updateNowPlaying(t);
    markPlaying();
  }, 500);
})();
