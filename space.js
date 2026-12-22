/* Pulse Work · fond spatial derrière le globe (le globe et ses fonctions ne changent pas).
   Couches : nébuleuses et voie lactée (dessinées une fois), étoiles qui scintillent, étoile filante de temps en temps.
   L'ambiance suit l'heure de l'appareil : matin, après-midi, soir, nuit. */
(function () {
  'use strict';
  var cv = document.getElementById('space'); if (!cv || !cv.getContext) return;
  var ctx = cv.getContext('2d'), W = 0, H = 0, D = 1, base = null, prev = null, fadeT = 0, mood = '', forced = '';
  if (!ctx) return;
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Graine fixe : le ciel reste le même d'une ouverture à l'autre.
  var seed = 7; function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
  var MOODS = {
    // fond haut, fond bas, lueur d'horizon, nébuleuses, densité et éclat des étoiles, extras
    matin:     { top: '#0a1a33', bot: '#123250', glow: [[0.15, 1.05, 0.75, 'rgba(255,190,120,.30)'], [0.05, 0.95, 0.55, 'rgba(80,220,230,.22)']], neb: ['rgba(60,200,230,.16)', 'rgba(120,170,255,.12)', 'rgba(255,170,130,.08)'], stars: 0.55, way: 0.35, sun: null, aurora: 0 },
    apresmidi: { top: '#071a3a', bot: '#0b2a55', glow: [[0.5, 1.15, 0.9, 'rgba(56,217,245,.18)']], neb: ['rgba(56,217,245,.18)', 'rgba(90,140,255,.14)', 'rgba(140,120,255,.08)'], stars: 0.5, way: 0.3, sun: [0.86, 0.1], aurora: 0 },
    soir:      { top: '#0b0f2a', bot: '#2a1440', glow: [[0.9, 1.05, 0.85, 'rgba(255,110,140,.26)'], [0.75, 1.1, 0.6, 'rgba(255,160,90,.16)']], neb: ['rgba(150,110,255,.18)', 'rgba(255,100,160,.12)', 'rgba(56,217,245,.10)'], stars: 0.8, way: 0.5, sun: null, aurora: 0 },
    nuit:      { top: '#03060f', bot: '#081326', glow: [[0.5, 1.2, 0.9, 'rgba(40,90,200,.14)']], neb: ['rgba(56,217,245,.12)', 'rgba(139,123,255,.12)', 'rgba(40,80,200,.12)'], stars: 1, way: 0.75, sun: null, aurora: 1 }
  };
  function moodNow() { if (forced) return forced; var h = new Date().getHours(); return h < 5 ? 'nuit' : h < 11 ? 'matin' : h < 17 ? 'apresmidi' : h < 20 ? 'soir' : 'nuit'; }
  var twinkle = [], shoot = null, nextShoot = 0;

  function paint(m) {
    var c = document.createElement('canvas'); c.width = W * D; c.height = H * D;
    var g = c.getContext('2d'); g.scale(D, D); seed = 7;
    var M = MOODS[m], L = Math.max(W, H);
    var bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, M.top); bg.addColorStop(1, M.bot); g.fillStyle = bg; g.fillRect(0, 0, W, H);
    M.glow.forEach(function (o) { var r = g.createRadialGradient(o[0] * W, o[1] * H, 0, o[0] * W, o[1] * H, o[2] * L); r.addColorStop(0, o[3]); r.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = r; g.fillRect(0, 0, W, H); });
    // Nébuleuses : nuages doux faits de nombreuses taches floues
    g.globalCompositeOperation = 'lighter';
    for (var k = 0; k < 3; k++) {
      var cx = (0.2 + 0.6 * rnd()) * W, cy = (0.15 + 0.6 * rnd()) * H, spread = (0.25 + 0.2 * rnd()) * L;
      for (var i = 0; i < 26; i++) {
        var a = rnd() * 6.283, d = Math.pow(rnd(), 0.7) * spread, x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d * 0.6, r0 = (0.06 + 0.12 * rnd()) * L;
        var gr = g.createRadialGradient(x, y, 0, x, y, r0); gr.addColorStop(0, M.neb[k]); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x - r0, y - r0, r0 * 2, r0 * 2);
      }
    }
    // Voie lactée : une bande diagonale de poussière d'étoiles
    g.save(); g.translate(W / 2, H / 2); g.rotate(-0.55);
    var band = g.createLinearGradient(0, -L * 0.18, 0, L * 0.18); band.addColorStop(0, 'rgba(0,0,0,0)'); band.addColorStop(0.5, 'rgba(180,210,255,' + (0.07 * M.way) + ')'); band.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = band; g.fillRect(-L, -L * 0.18, L * 2, L * 0.36);
    for (i = 0; i < 1400 * M.way; i++) { var bx = (rnd() - 0.5) * L * 2, by = (rnd() + rnd() + rnd() - 1.5) * L * 0.09; g.fillStyle = 'rgba(220,235,255,' + (0.12 + 0.35 * rnd()) * M.way + ')'; g.fillRect(bx, by, 0.7, 0.7); }
    g.restore();
    g.globalCompositeOperation = 'source-over';
    // Étoiles lointaines fixes
    var n = Math.round((W * H) / 900 * M.stars);
    for (i = 0; i < n; i++) { var s = rnd() < 0.92 ? 0.6 : 1.1, al = (0.25 + 0.6 * rnd()) * (0.5 + 0.5 * M.stars); g.fillStyle = rnd() < 0.12 ? 'rgba(170,230,255,' + al + ')' : rnd() < 0.08 ? 'rgba(255,220,190,' + al + ')' : 'rgba(235,242,255,' + al + ')'; g.beginPath(); g.arc(rnd() * W, rnd() * H, s, 0, 6.283); g.fill(); }
    // Soleil lointain (après-midi), sobre : un halo et de fines raies
    if (M.sun) {
      var sx = M.sun[0] * W, sy = M.sun[1] * H, sr = g.createRadialGradient(sx, sy, 0, sx, sy, L * 0.35);
      sr.addColorStop(0, 'rgba(255,255,255,.55)'); sr.addColorStop(0.04, 'rgba(210,245,255,.35)'); sr.addColorStop(0.25, 'rgba(56,217,245,.08)'); sr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = sr; g.fillRect(0, 0, W, H);
      g.save(); g.translate(sx, sy); g.globalCompositeOperation = 'lighter';
      for (i = 0; i < 6; i++) { g.rotate(Math.PI / 6 + rnd() * 0.2); var ray = g.createLinearGradient(-L * 0.3, 0, L * 0.3, 0); ray.addColorStop(0, 'rgba(0,0,0,0)'); ray.addColorStop(0.5, 'rgba(200,240,255,.06)'); ray.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = ray; g.fillRect(-L * 0.3, -0.8, L * 0.6, 1.6); }
      g.restore();
    }
    // Étoiles qui scintillent (dessinées à chaque image)
    twinkle = []; var tn = Math.round(70 + 90 * M.stars);
    for (i = 0; i < tn; i++) twinkle.push({ x: rnd() * W, y: rnd() * H, r: 0.8 + rnd() * 1.3, p: rnd() * 6.283, v: 0.6 + rnd() * 1.6, c: rnd() < 0.2 ? '170,235,255' : rnd() < 0.1 ? '255,215,180' : '255,255,255', a: (0.5 + 0.5 * rnd()) * (0.55 + 0.45 * M.stars) });
    return c;
  }
  function resize() {
    D = Math.min(window.devicePixelRatio || 1, 2); W = window.innerWidth; H = window.innerHeight;
    cv.width = W * D; cv.height = H * D; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    mood = moodNow(); base = paint(mood); prev = null; draw(performance.now());
  }
  function aurora(t) {
    var M = MOODS[mood]; if (!M.aurora) return;
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    for (var k = 0; k < 2; k++) {
      ctx.beginPath(); var y0 = H * (0.1 + k * 0.07);
      for (var x = -20; x <= W + 20; x += 20) { var y = y0 + Math.sin(x / W * 5 + t / 4000 + k * 2) * H * 0.03 + Math.sin(x / W * 11 - t / 2600) * H * 0.012; x === -20 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
      ctx.lineWidth = H * 0.06; ctx.strokeStyle = k ? 'rgba(139,123,255,.05)' : 'rgba(80,240,200,.06)'; ctx.filter = 'blur(14px)'; ctx.stroke();
    }
    ctx.restore(); ctx.filter = 'none';
  }
  function draw(t) {
    ctx.setTransform(D, 0, 0, D, 0, 0);
    ctx.globalAlpha = 1; ctx.drawImage(base, 0, 0, W, H);
    if (prev) { var f = Math.min(1, (t - fadeT) / 3000); if (f >= 1) prev = null; else { ctx.globalAlpha = 1 - f; ctx.drawImage(prev, 0, 0, W, H); ctx.globalAlpha = 1; } }
    aurora(t);
    for (var i = 0; i < twinkle.length; i++) {
      var s = twinkle[i], a = reduce ? s.a : s.a * (0.55 + 0.45 * Math.sin(t / 1000 * s.v + s.p));
      ctx.fillStyle = 'rgba(' + s.c + ',' + a.toFixed(3) + ')'; ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.283); ctx.fill();
      if (s.r > 1.7 && a > 0.6) { ctx.fillStyle = 'rgba(' + s.c + ',' + (a * 0.25).toFixed(3) + ')'; ctx.fillRect(s.x - s.r * 3, s.y - 0.3, s.r * 6, 0.6); ctx.fillRect(s.x - 0.3, s.y - s.r * 3, 0.6, s.r * 6); }
    }
    if (!reduce) {
      if (!shoot && t > nextShoot && mood !== 'apresmidi') { var a0 = 0.35 + Math.random() * 0.4; shoot = { x: Math.random() * W * 0.7 + W * 0.15, y: Math.random() * H * 0.35, dx: Math.cos(a0), dy: Math.sin(a0), t0: t }; nextShoot = t + 9000 + Math.random() * 14000; }
      if (shoot) {
        var e = (t - shoot.t0) / 900; if (e >= 1) shoot = null;
        else { var len = 120, hx = shoot.x + shoot.dx * e * 320, hy = shoot.y + shoot.dy * e * 320, gr = ctx.createLinearGradient(hx, hy, hx - shoot.dx * len, hy - shoot.dy * len);
          gr.addColorStop(0, 'rgba(255,255,255,' + (0.9 * (1 - e)) + ')'); gr.addColorStop(1, 'rgba(127,233,255,0)'); ctx.strokeStyle = gr; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx - shoot.dx * len, hy - shoot.dy * len); ctx.stroke(); }
      }
    }
  }
  var last = 0, raf = 0;
  function loop(t) {
    raf = requestAnimationFrame(loop);
    if (document.hidden || document.body.classList.contains('pre-entry')) return;
    if (t - last < 33) return; last = t; // 30 images par seconde suffisent
    draw(t);
  }
  function check() { var m = moodNow(); if (m !== mood) { prev = reduce ? null : base; fadeT = performance.now(); mood = m; base = paint(m); if (reduce) draw(fadeT); } }
  var rt = 0; window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(resize, 200); });
  setInterval(check, 60000); document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
  resize(); if (!reduce) raf = requestAnimationFrame(loop);
  window.NPSpace = { get mood() { return mood; }, set: function (m) { forced = MOODS[m] ? m : ''; check(); draw(performance.now()); }, moods: Object.keys(MOODS) };
})();
