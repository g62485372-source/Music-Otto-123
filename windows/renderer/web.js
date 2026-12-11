'use strict';
// Блок «Скачать из интернета»: ссылка -> песня в библиотеке.
(function () {
  const grp = $('#webGroup');
  if (!hasOtto || !window.otto.webDownload) { grp.classList.add('hidden'); return; }
  const url = $('#webUrl');
  const go = $('#webGo');
  const prog = $('#webProg');
  let busy = false;

  const setBusy = (b) => { busy = b; go.disabled = b; $('#webUpd').disabled = b; url.disabled = b; };

  window.otto.onWebState((s) => {
    if (!s.text) { prog.classList.add('hidden'); return; }
    prog.classList.remove('hidden');
    $('#webProgText').textContent = s.percent == null ? s.text : `${s.text} ${s.percent}%`;
    $('#webProgBar').style.width = `${s.percent == null ? 100 : s.percent}%`;
    $('#webProgBar').classList.toggle('indef', s.percent == null);
  });

  window.otto.onWebItem((it) => {
    const key = `${it.size}|${it.duration}|${it.title}|${it.artist}`;
    const old = lib.tracks[key];
    if (old && old.local) { window.otto.removeFiles([it.file]); toast(`«${it.title}» уже есть`); return; }
    lib.tracks[key] = {
      key, id: null, title: it.title, artist: it.artist, album: '', duration: it.duration, size: it.size,
      local: it.file, art: it.art, status: 'visible', onPhone: false, ord: 1e9, ts: Date.now(), st: 'done',
    };
    saveLib(true);
    applyFilter();
    updateLibUi();
  });

  async function start() {
    if (busy) return;
    const u = url.value.trim();
    if (!u) { toast('Сначала вставь ссылку'); url.focus(); return; }
    setBusy(true);
    const r = await window.otto.webDownload({ url: u, playlist: $('#webList').checked, proxy: $('#webProxy').value.trim() });
    setBusy(false);
    if (r.ok) { url.value = ''; toast(r.added > 1 ? `Скачано песен: ${r.added}` : 'Песня скачана и добавлена в список', 4000); }
    else if (r.cancelled) toast('Остановлено');
    else toast(r.error || 'Не получилось скачать', 7000);
  }

  try { $('#webProxy').value = localStorage.getItem('webProxy') || ''; } catch { /* ignore */ }
  $('#webProxy').addEventListener('change', () => { try { localStorage.setItem('webProxy', $('#webProxy').value.trim()); } catch { /* ignore */ } });
  go.onclick = start;
  url.addEventListener('keydown', (e) => { if (e.key === 'Enter') start(); });
  $('#webStop').onclick = () => window.otto.webCancel();
  $('#webUpd').onclick = async () => {
    setBusy(true);
    const r = await window.otto.webUpdate();
    setBusy(false);
    toast(r.error ? r.error : (r.text || 'Готово'), 5000);
  };
})();
