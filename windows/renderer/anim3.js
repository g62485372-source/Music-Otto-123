'use strict';
// Пак новых анимаций фона (14 штук). Подключается после anim2.js.
(function () {
  const X = window.FX_EXTRA;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const TAU = 6.2832;

  X.warp = ({ ctx, W, H, dt, sp, bass, dens, alpha, rgb, S }) => {
    const n = Math.round(150 * dens); S.p = S.p || [];
    while (S.p.length < n) S.p.push({ a: rnd(0, TAU), r: rnd(0.02, 1), v: rnd(0.2, 0.6) });
    S.p.length = n;
    const cx = W / 2, cy = H / 2, R = Math.hypot(W, H) / 2;
    ctx.lineWidth = 1.4;
    for (const p of S.p) {
      const r0 = p.r; p.r += dt * p.v * sp * (1 + bass * 3) * (0.3 + p.r * 1.6);
      if (p.r > 1.1) { p.r = rnd(0.01, 0.08); p.a = rnd(0, TAU); }
      const x0 = cx + Math.cos(p.a) * r0 * R, y0 = cy + Math.sin(p.a) * r0 * R, x1 = cx + Math.cos(p.a) * p.r * R, y1 = cy + Math.sin(p.a) * p.r * R;
      ctx.strokeStyle = `rgba(${rgb},${Math.min(1, p.r * 1.4) * alpha})`;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    }
  };

  X.bubbles = ({ ctx, W, H, dt, sp, bass, dens, alpha, rgb, T, S }) => {
    const n = Math.round(40 * dens); S.b = S.b || [];
    while (S.b.length < n) S.b.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(6, 34), v: rnd(14, 50), ph: rnd(0, TAU) });
    S.b.length = n;
    for (const b of S.b) {
      b.y -= b.v * dt * sp * (1 + bass); b.x += Math.sin(T + b.ph) * 12 * dt;
      if (b.y < -b.r * 2) { b.y = H + b.r * 2; b.x = rnd(0, W); }
      ctx.strokeStyle = `rgba(${rgb},${0.35 * alpha})`; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, TAU); ctx.stroke();
      ctx.fillStyle = `rgba(255,255,255,${0.3 * alpha})`;
      ctx.beginPath(); ctx.arc(b.x - b.r * 0.35, b.y - b.r * 0.35, b.r * 0.18, 0, TAU); ctx.fill();
    }
  };

  X.embers = ({ ctx, W, H, dt, sp, bass, dens, alpha, rgb, T, S }) => {
    const n = Math.round(90 * dens); S.e = S.e || [];
    while (S.e.length < n) S.e.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(0.8, 2.6), v: rnd(30, 90), ph: rnd(0, TAU) });
    S.e.length = n;
    for (const e of S.e) {
      e.y -= e.v * dt * sp * (1 + bass * 2); e.x += Math.sin(T * 1.5 + e.ph) * 26 * dt;
      if (e.y < -10) { e.y = H + 10; e.x = rnd(0, W); }
      const f = 0.5 + 0.5 * Math.sin(T * 5 + e.ph), R = e.r * 4;
      const g = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, R);
      g.addColorStop(0, `rgba(${rgb},${0.8 * f * alpha})`); g.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = g; ctx.fillRect(e.x - R, e.y - R, R * 2, R * 2);
    }
  };

  X.plasma = ({ ctx, W, H, sp, bass, alpha, rgb, T }) => {
    const cell = 40, k = 1 + bass * 1.5;
    for (let y = 0; y < H; y += cell) for (let x = 0; x < W; x += cell) {
      const v = (Math.sin(x / 120 + T * k) + Math.sin(y / 90 - T * 0.8) + Math.sin((x + y) / 150 + T * 0.6) + Math.sin(Math.hypot(x - W / 2, y - H / 2) / 110 - T)) / 4;
      ctx.fillStyle = `rgba(${rgb},${(0.5 + 0.5 * v) * 0.35 * alpha})`;
      ctx.fillRect(x, y, cell + 1, cell + 1);
    }
  };

  X.tunnel = ({ ctx, W, H, sp, bass, dens, alpha, rgb, T }) => {
    const n = Math.round(14 * dens) + 4, cx = W / 2, cy = H / 2, R = Math.hypot(W, H) / 2;
    ctx.lineWidth = 1.5;
    for (let i = 0; i < n; i++) {
      const f = ((i / n + T * 0.12) % 1), r = Math.pow(f, 2.2) * R * (1 + bass * 0.12);
      ctx.strokeStyle = `rgba(${rgb},${f * 0.5 * alpha})`;
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(T * 0.15 + f * 0.6);
      ctx.strokeRect(-r, -r * 0.6, r * 2, r * 1.2); ctx.restore();
    }
  };

  X.galaxy = ({ ctx, W, H, dt, sp, bass, dens, alpha, rgb, S }) => {
    const n = Math.round(260 * dens); S.g = S.g || [];
    while (S.g.length < n) S.g.push({ r: Math.pow(Math.random(), 0.6), a: rnd(0, TAU), arm: Math.floor(rnd(0, 3)), s: rnd(0.6, 1.8) });
    S.g.length = n; S.rot = (S.rot || 0) + dt * 0.06 * sp * (1 + bass);
    const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.48;
    for (const p of S.g) {
      const ang = p.arm * 2.094 + p.r * 5 + S.rot + p.a * 0.08;
      const x = cx + Math.cos(ang) * p.r * R * 1.5, y = cy + Math.sin(ang) * p.r * R * 0.8;
      ctx.fillStyle = `rgba(${rgb},${(1 - p.r) * 0.8 * alpha})`;
      ctx.beginPath(); ctx.arc(x, y, p.s, 0, TAU); ctx.fill();
    }
  };

  X.lightning = ({ ctx, W, H, dt, sp, bass, alpha, rgb, S }) => {
    S.cd = (S.cd === undefined ? 1 : S.cd) - dt * sp;
    if ((S.cd <= 0 && Math.random() < 0.05) || (bass > 0.8 && S.cd < 0.5)) {
      const pts = []; let x = rnd(W * 0.15, W * 0.85), y = 0;
      while (y < H * rnd(0.5, 0.9)) { pts.push([x, y]); x += rnd(-40, 40); y += rnd(18, 50); }
      S.bolt = { pts, life: 0.35 }; S.cd = rnd(1.2, 4);
    }
    if (S.bolt) {
      const b = S.bolt; b.life -= dt;
      if (b.life <= 0) S.bolt = null; else {
        const a = (b.life / 0.35) * alpha;
        ctx.strokeStyle = `rgba(${rgb},${a})`; ctx.lineWidth = 2.5; ctx.shadowColor = `rgb(${rgb})`; ctx.shadowBlur = 18;
        ctx.beginPath(); b.pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.stroke(); ctx.shadowBlur = 0;
        ctx.fillStyle = `rgba(${rgb},${a * 0.12})`; ctx.fillRect(0, 0, W, H);
      }
    }
  };

  X.petals = ({ ctx, W, H, dt, sp, bass, dens, alpha, T, S }) => {
    const n = Math.round(45 * dens); S.p = S.p || [];
    while (S.p.length < n) S.p.push({ x: rnd(0, W), y: rnd(0, H), s: rnd(5, 11), v: rnd(24, 60), ph: rnd(0, TAU), rot: rnd(0, TAU) });
    S.p.length = n;
    for (const p of S.p) {
      p.y += p.v * dt * sp; p.x += (Math.sin(T * 0.8 + p.ph) * 30 + 14 + bass * 40) * dt; p.rot += dt * 1.2;
      if (p.y > H + 12 || p.x > W + 12) { p.y = -12; p.x = rnd(-20, W); }
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = `rgba(255,255,255,${0.5 * alpha})`;
      ctx.beginPath(); ctx.ellipse(0, 0, p.s, p.s * 0.55 * Math.abs(Math.cos(T + p.ph)) + 1, 0, 0, TAU); ctx.fill(); ctx.restore();
    }
  };

  X.bokeh = ({ ctx, W, H, dt, sp, bass, dens, alpha, rgb, T, S }) => {
    const n = Math.round(22 * dens); S.k = S.k || [];
    while (S.k.length < n) S.k.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(20, 80), vx: rnd(-8, 8), vy: rnd(-8, 8), ph: rnd(0, TAU) });
    S.k.length = n;
    for (const k of S.k) {
      k.x += k.vx * dt * sp; k.y += k.vy * dt * sp;
      if (k.x < -90) k.x = W + 90; if (k.x > W + 90) k.x = -90; if (k.y < -90) k.y = H + 90; if (k.y > H + 90) k.y = -90;
      const a = (0.1 + 0.08 * Math.sin(T * 0.7 + k.ph) + bass * 0.08) * alpha, r = k.r * (1 + bass * 0.2);
      ctx.fillStyle = `rgba(${rgb},${a})`; ctx.beginPath(); ctx.arc(k.x, k.y, r, 0, TAU); ctx.fill();
      ctx.strokeStyle = `rgba(${rgb},${a * 1.6})`; ctx.lineWidth = 1.5; ctx.stroke();
    }
  };

  X.hexes = ({ ctx, W, H, sp, bass, alpha, rgb, T }) => {
    const r = 34, h = r * 0.866;
    ctx.lineWidth = 1;
    for (let row = 0, y = 0; y < H + r; row++, y += h) for (let x = (row % 2) * r * 1.5; x < W + r; x += r * 3) {
      const d = Math.hypot(x - W / 2, y - H / 2), w = 0.5 + 0.5 * Math.sin(d / 90 - T * 1.6);
      ctx.strokeStyle = `rgba(${rgb},${(0.06 + w * (0.25 + bass * 0.3)) * alpha})`;
      ctx.beginPath(); for (let i = 0; i < 6; i++) { const a = i * 1.0472; ctx.lineTo(x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92); } ctx.closePath(); ctx.stroke();
    }
  };

  X.scope = ({ ctx, W, H, bass, dens, alpha, rgb, T }) => {
    const n = Math.max(2, Math.round(5 * dens));
    ctx.lineWidth = 1.6;
    for (let i = 0; i < n; i++) {
      ctx.strokeStyle = `rgba(${rgb},${(0.5 - i * 0.07) * alpha})`; ctx.beginPath();
      for (let x = 0; x <= W; x += 6) {
        const u = x / W, env = Math.sin(u * Math.PI);
        const y = H / 2 + Math.sin(u * (10 + i * 3) + T * (1.5 + i * 0.4)) * env * (40 + bass * 160) * (1 - i * 0.12) + Math.sin(u * 30 - T * 3) * env * 8;
        x ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
  };

  X.confetti = ({ ctx, W, H, dt, sp, bass, dens, alpha, T, S }) => {
    const n = Math.round(70 * dens); S.c = S.c || [];
    while (S.c.length < n) S.c.push({ x: rnd(0, W), y: rnd(-H, H), w: rnd(4, 9), v: rnd(40, 110), ph: rnd(0, TAU), hue: rnd(0, 360) });
    S.c.length = n;
    for (const c of S.c) {
      c.y += c.v * dt * sp * (1 + bass); c.x += Math.sin(T + c.ph) * 20 * dt;
      if (c.y > H + 10) { c.y = -10; c.x = rnd(0, W); }
      ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(T * 2 + c.ph);
      ctx.fillStyle = `hsla(${c.hue},80%,65%,${0.55 * alpha})`; ctx.fillRect(-c.w / 2, -c.w / 4, c.w, c.w / 2 * Math.abs(Math.cos(T * 3 + c.ph)) + 1); ctx.restore();
    }
  };

  X.radar = ({ ctx, W, H, dt, sp, bass, alpha, rgb, S }) => {
    S.a = (S.a || 0) + dt * 1.1 * sp * (1 + bass); const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.46;
    ctx.strokeStyle = `rgba(${rgb},${0.16 * alpha})`; ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) { ctx.beginPath(); ctx.arc(cx, cy, (R * i) / 4, 0, TAU); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
    for (let i = 0; i < 40; i++) {
      const a = S.a - i * 0.03;
      ctx.strokeStyle = `rgba(${rgb},${(1 - i / 40) * 0.5 * alpha})`; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); ctx.stroke();
    }
  };

  X.helix = ({ ctx, W, H, bass, alpha, rgb, T }) => {
    const n = 38, amp = H * 0.18 * (1 + bass * 0.5);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * W, a = i * 0.32 + T * 1.4;
      const y1 = H / 2 + Math.sin(a) * amp, y2 = H / 2 - Math.sin(a) * amp, d = Math.cos(a);
      ctx.strokeStyle = `rgba(${rgb},${0.15 * alpha})`; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, y1); ctx.lineTo(x, y2); ctx.stroke();
      ctx.fillStyle = `rgba(${rgb},${(0.45 + 0.35 * d) * alpha})`; ctx.beginPath(); ctx.arc(x, y1, 4 + d * 2, 0, TAU); ctx.fill();
      ctx.fillStyle = `rgba(${rgb},${(0.45 - 0.35 * d) * alpha})`; ctx.beginPath(); ctx.arc(x, y2, 4 - d * 2, 0, TAU); ctx.fill();
    }
  };

  const bg = CUSTOM.find((g) => g.id === 'fxbg').items.find((i) => i.id === 'bgAnim');
  bg.options.push(['warp', 'Гипердрайв'], ['bubbles', 'Пузыри'], ['embers', 'Угли'], ['plasma', 'Плазма'], ['tunnel', 'Туннель'], ['galaxy', 'Галактика'], ['lightning', 'Молнии'], ['petals', 'Лепестки'], ['bokeh', 'Боке'], ['hexes', 'Соты'], ['scope', 'Осциллограф'], ['confetti', 'Конфетти'], ['radar', 'Радар'], ['helix', 'Спираль ДНК']);
  renderCustom();
})();
