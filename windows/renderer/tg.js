'use strict';
// Настройки Telegram-бота Otto-тян: вставить ключ, подключить, смотреть состояние.
(function () {
  let st = { running: false, username: '', paired: false, msg: '', has: false };
  let draw = null;
  const text = () => {
    if (!hasOtto || !window.otto.tgConnect) return 'Бот работает в установленной программе.';
    if (!st.running && !st.has) return 'Не подключён.';
    const who = st.username ? '@' + st.username : 'бот';
    const m = (st.msg || (st.running ? 'Жду песни…' : 'Отключено')).replace(/[.…]+$/, (x) => x);
    const pair = st.running && !st.paired ? ' Открой его в Telegram и нажми «Начать» (/start).' : '';
    return `${who}: ${m}${/[.…!]$/.test(m) ? '' : '.'}${pair}`;
  };
  function render(box) {
    box.innerHTML = '';
    const help = document.createElement('div');
    help.className = 'css-help';
    help.innerHTML = '1. В Telegram найди <b>@BotFather</b>, отправь ему <code>/newbot</code>, придумай имя (например, Otto-тян) и адрес на латинице, заканчивающийся на <code>bot</code>.<br>2. Он пришлёт ключ вида <code>123456789:AAH…</code>. Вставь его сюда и нажми «Подключить» (ключ секретный, никому не показывай).<br>3. Открой своего бота и нажми «Начать». Дальше пересылай ему песни, и они появятся в плеере.';
    box.appendChild(help);
    const row = document.createElement('div');
    row.className = 'skin-row';
    const inp = document.createElement('input');
    inp.type = 'password'; inp.placeholder = 'Ключ бота'; inp.autocomplete = 'off'; inp.id = 'tgToken';
    inp.style.cssText = 'flex:1;min-width:0;background:rgba(255,255,255,.06);color:inherit;border:1px solid var(--line);border-radius:10px;padding:8px 10px;font:inherit';
    const go = document.createElement('button'); go.textContent = 'Подключить';
    const off = document.createElement('button'); off.textContent = 'Отключить';
    row.append(inp, go, off);
    box.appendChild(row);
    const status = document.createElement('div');
    status.className = 'css-help'; status.id = 'tgStatus'; status.textContent = text();
    box.appendChild(status);
    draw = () => { status.textContent = text(); };
    go.onclick = async () => {
      if (!hasOtto || !window.otto.tgConnect) { toast('Бот работает в установленной программе'); return; }
      go.disabled = true; status.textContent = 'Подключаюсь…';
      const r = await window.otto.tgConnect(inp.value);
      go.disabled = false;
      if (r.error) { status.textContent = r.error; return; }
      inp.value = ''; st.has = true; st.running = true; st.username = r.username; st.paired = r.paired; st.msg = 'Жду песни…'; draw();
      toast('Бот подключён');
    };
    off.onclick = async () => { if (hasOtto && window.otto.tgDisconnect) { await window.otto.tgDisconnect(); st = { running: false, username: '', paired: false, msg: '', has: false }; draw(); toast('Бот отключён'); } };
  }
  CUSTOM.splice(1, 0, { id: 'tg', title: 'Telegram-бот (Otto-тян)', items: [{ id: '_tg', type: 'custom', label: 'Telegram-бот', render }] });
  if (hasOtto && window.otto.tgStatus) {
    window.otto.tgStatus().then((s) => { st = Object.assign(st, s); if (draw) draw(); });
    window.otto.onTgState((s) => { st = Object.assign(st, s, { has: true }); if (draw) draw(); });
  }
  renderCustom();
})();
