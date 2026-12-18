/* Numérika Prospect : globe 3D en arrière-plan (canvas 2D + d3-geo, hors ligne, aucun WebGL). */
(function () {
  'use strict';
  var d3 = window.d3, GEO = window.NP_GEO, cv = document.getElementById('globe');
  if (!d3 || !d3.geoOrthographic || !GEO || !cv || !cv.getContext) { document.body.classList.add('no-globe'); window.NPGlobe = null; return; }
  var ctx = cv.getContext('2d'), base = document.createElement('canvas'), bctx = base.getContext('2d');
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var proj = d3.geoOrthographic().clipAngle(90).precision(0.4), bpath = d3.geoPath(proj, bctx);
  var grat = d3.geoGraticule10(), sphere = { type: 'Sphere' };
  var benin = GEO.features.filter(function (f) { return f.id === '204'; });
  var HUB = [2.41833, 6.36536]; /* Cotonou */
  /* Liaisons décoratives (effet électrique) : capitales voisines, pas des données */
  var LINKS = [[1.2228, 6.1319], [3.3792, 6.5244], [-0.1870, 5.6037], [2.1098, 13.5116], [-1.5197, 12.3714], [-4.0083, 5.3600], [7.4951, 9.0579]];
  var W = 0, H = 0, M = 0, DPR = 1, cur = { r: [-60, -5], k: 0.3, y: 0.42 }, dirty = true, pins = [], drawn = [], focusP = null, onPin = null, tw = null, mode = 'home';
  var HOME = function () { return { r: [-2.3, -7.6], k: 0.52, y: 0.23 }; };
  function setProj(v) { proj.rotate([v.r[0], v.r[1], 0]).scale(v.k * M).translate([W / 2, v.y * H]); }
  function size() {
    DPR = Math.min(2, window.devicePixelRatio || 1); W = innerWidth; H = innerHeight; M = Math.min(W, H);
    cv.width = base.width = Math.round(W * DPR); cv.height = base.height = Math.round(H * DPR);
    cv.style.width = W + 'px'; cv.style.height = H + 'px'; dirty = true;
  }
  function drawBase() {
    setProj(cur); var c = bctx, k = proj.scale(), t = proj.translate();
    c.setTransform(DPR, 0, 0, DPR, 0, 0); c.clearRect(0, 0, W, H);
    var g = c.createRadialGradient(t[0] - k * .35, t[1] - k * .4, k * .1, t[0], t[1], k * 1.25);
    g.addColorStop(0, 'rgba(70,140,220,.0)'); g.addColorStop(.8, 'rgba(60,170,255,.10)'); g.addColorStop(1, 'rgba(60,170,255,0)');
    c.fillStyle = g; c.beginPath(); c.arc(t[0], t[1], k * 1.25, 0, 7); c.fill();
    var o = c.createRadialGradient(t[0] - k * .3, t[1] - k * .35, k * .05, t[0], t[1], k);
    o.addColorStop(0, '#163e6e'); o.addColorStop(.6, '#0c2546'); o.addColorStop(1, '#06122a');
    c.beginPath(); bpath(sphere); c.fillStyle = o; c.fill();
    c.beginPath(); bpath(grat); c.strokeStyle = 'rgba(120,200,255,.07)'; c.lineWidth = .6; c.stroke();
    c.beginPath(); bpath(GEO); c.fillStyle = 'rgba(40,190,170,.20)'; c.fill();
    c.strokeStyle = 'rgba(120,255,230,.42)'; c.lineWidth = .7; c.stroke();
    c.beginPath(); bpath({ type: 'FeatureCollection', features: benin }); c.fillStyle = 'rgba(217,178,108,.42)'; c.fill();
    c.shadowColor = '#f3c97a'; c.shadowBlur = 10; c.strokeStyle = '#f3c97a'; c.lineWidth = 1.3; c.stroke(); c.shadowBlur = 0;
    c.beginPath(); bpath(sphere); c.strokeStyle = 'rgba(110,210,255,.35)'; c.lineWidth = 1.2; c.stroke();
    dirty = false;
  }
  function vis(p) { var r = proj.rotate(); return d3.geoDistance(p, [-r[0], -r[1]]) < Math.PI / 2 - .02; }
  function arc(a, b, t0, now) {
    var ip = d3.geoInterpolate(a, b), d = d3.geoDistance(a, b), t = proj.translate(), pts = [], i, p, xy, lift;
    for (i = 0; i <= 24; i++) {
      p = ip(i / 24); if (!vis(p)) { pts.push(null); continue; }
      xy = proj(p); lift = 1 + Math.min(.22, d * .9) * Math.sin(Math.PI * i / 24);
      pts.push([t[0] + (xy[0] - t[0]) * lift, t[1] + (xy[1] - t[1]) * lift]);
    }
    ctx.beginPath(); var on = false;
    pts.forEach(function (q) { if (!q) { on = false; return; } if (on) ctx.lineTo(q[0], q[1]); else { ctx.moveTo(q[0], q[1]); on = true; } });
    ctx.strokeStyle = 'rgba(120,230,255,.22)'; ctx.lineWidth = 1; ctx.stroke();
    var f = ((now / 2200) + t0) % 1, j = Math.floor(f * 24), q = pts[j];
    if (q) { ctx.beginPath(); ctx.arc(q[0], q[1], 2.2, 0, 7); ctx.fillStyle = 'rgba(190,250,255,.95)'; ctx.shadowColor = '#7fe9ff'; ctx.shadowBlur = 12; ctx.fill(); ctx.shadowBlur = 0; }
  }
  function groups() { /* regroupe les repères trop proches à l'écran */
    var out = [];
    pins.forEach(function (p) {
      var ll = [p.lon, p.lat]; if (!vis(ll)) return; var xy = proj(ll), g = null;
      out.some(function (o) { if (Math.hypot(o.x - xy[0], o.y - xy[1]) < 20) { g = o; return true; } });
      if (g) { g.items.push(p); g.n += p.n; } else out.push({ x: xy[0], y: xy[1], items: [p], n: p.n });
    });
    return out;
  }
  function frame(now) {
    if (tw) {
      var e = Math.min(1, (now - tw.t0) / tw.ms), s = e < .5 ? 4 * e * e * e : 1 - Math.pow(-2 * e + 2, 3) / 2;
      cur = { r: [tw.a.r[0] + (tw.b.r[0] - tw.a.r[0]) * s, tw.a.r[1] + (tw.b.r[1] - tw.a.r[1]) * s], k: Math.exp(Math.log(tw.a.k) + (Math.log(tw.b.k) - Math.log(tw.a.k)) * s), y: tw.a.y + (tw.b.y - tw.a.y) * s };
      dirty = true; if (e >= 1) { var nx = tw.next; tw = null; if (nx) nx(); }
    } else if (mode === 'home' && !drag && !reduce) { cur.r[0] -= .012; dirty = true; }
    if (dirty) drawBase(); else setProj(cur);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.clearRect(0, 0, W, H); ctx.drawImage(base, 0, 0, W, H);
    var pulse = (Math.sin(now / 420) + 1) / 2;
    if (cur.k < 6) LINKS.forEach(function (b, i) { arc(HUB, b, i / LINKS.length, now); });
    drawn = groups();
    drawn.forEach(function (g) {
      var big = g.items.length > 1, r = big ? 7 + Math.min(6, g.items.length) : 5;
      ctx.beginPath(); ctx.arc(g.x, g.y, r + 6 + pulse * 6, 0, 7); ctx.strokeStyle = 'rgba(243,201,122,' + (.35 - pulse * .25) + ')'; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.beginPath(); ctx.arc(g.x, g.y, r, 0, 7); ctx.fillStyle = '#f3c97a'; ctx.shadowColor = '#f3c97a'; ctx.shadowBlur = 14; ctx.fill(); ctx.shadowBlur = 0;
      ctx.fillStyle = '#16120b'; ctx.font = '700 10px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(g.n), g.x, g.y + .5);
      if (cur.k > 12 && !big) { ctx.font = '600 12px system-ui,sans-serif'; ctx.fillStyle = 'rgba(236,237,240,.9)'; ctx.textAlign = 'left'; ctx.fillText(g.items[0].label, g.x + r + 6, g.y); }
    });
    if (focusP && vis(focusP)) {
      var f = proj(focusP); ctx.beginPath(); ctx.arc(f[0], f[1], 10 + pulse * 14, 0, 7); ctx.strokeStyle = 'rgba(127,233,255,' + (.8 - pulse * .6) + ')'; ctx.lineWidth = 2; ctx.stroke();
      ctx.beginPath(); ctx.arc(f[0], f[1], 6, 0, 7); ctx.fillStyle = '#7fe9ff'; ctx.shadowColor = '#7fe9ff'; ctx.shadowBlur = 18; ctx.fill(); ctx.shadowBlur = 0;
    }
    if (!document.hidden && !reduce) raf = requestAnimationFrame(frame); else raf = 0;
  }
  var raf = 0; function kick() { if (!raf) raf = requestAnimationFrame(frame); }
  function go(b, ms, next) { if (reduce || !ms) { cur = b; dirty = true; tw = null; if (next) next(); kick(); return; } tw = { a: { r: cur.r.slice(), k: cur.k, y: cur.y }, b: b, t0: performance.now(), ms: ms, next: next }; kick(); }
  function at(lon, lat, k, y) { return { r: [-lon, -lat], k: k, y: y }; }
  /* Glisser = tourner ; pincer ou molette = zoomer ; toucher un repère = ouvrir la zone */
  var drag = null, ptrs = {};
  cv.addEventListener('pointerdown', function (e) {
    ptrs[e.pointerId] = [e.clientX, e.clientY]; cv.setPointerCapture(e.pointerId); tw = null;
    var ids = Object.keys(ptrs);
    if (ids.length === 2) { var a = ptrs[ids[0]], b = ptrs[ids[1]]; drag = { pinch: Math.hypot(a[0] - b[0], a[1] - b[1]), k: cur.k, moved: 9 }; }
    else drag = { x: e.clientX, y: e.clientY, r: cur.r.slice(), moved: 0 };
  });
  cv.addEventListener('pointermove', function (e) {
    if (!drag || !ptrs[e.pointerId]) return; ptrs[e.pointerId] = [e.clientX, e.clientY]; var ids = Object.keys(ptrs);
    if (drag.pinch && ids.length === 2) { var a = ptrs[ids[0]], b = ptrs[ids[1]]; cur.k = Math.max(.35, Math.min(140, drag.k * Math.hypot(a[0] - b[0], a[1] - b[1]) / drag.pinch)); mode = 'free'; dirty = true; kick(); return; }
    if (drag.pinch) return;
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
    if (drag.moved < 5) return; mode = 'free';
    cur.r[0] = drag.r[0] + dx * 57.3 / (cur.k * M); cur.r[1] = Math.max(-80, Math.min(80, drag.r[1] - dy * 57.3 / (cur.k * M)));
    dirty = true; kick();
  });
  function up(e) {
    var d = drag; delete ptrs[e.pointerId]; if (Object.keys(ptrs).length) return; drag = null;
    if (!d || d.moved >= 5) return; var hit = null, best = 26;
    drawn.forEach(function (g) { var dd = Math.hypot(g.x - e.clientX, g.y - e.clientY); if (dd < best) { best = dd; hit = g; } });
    if (!hit) return;
    if (hit.items.length > 1) { var p = proj.invert([hit.x, hit.y]); mode = 'free'; go(at(p[0], p[1], Math.min(140, cur.k * 5), cur.y), 900); }
    else if (onPin) onPin(hit.items[0].label);
  }
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', function (e) { delete ptrs[e.pointerId]; drag = null; });
  cv.addEventListener('wheel', function (e) { e.preventDefault(); tw = null; mode = 'free'; cur.k = Math.max(.35, Math.min(140, cur.k * Math.exp(-e.deltaY * .0015))); dirty = true; kick(); }, { passive: false });
  addEventListener('resize', function () { size(); kick(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) kick(); });
  window.NPGlobe = {
    setPins: function (list) { pins = (list || []).filter(function (p) { return p.lat != null; }); kick(); },
    onPin: function (fn) { onPin = fn; },
    focus: function (z) { if (!z || z.lat == null) { focusP = null; return; } focusP = [z.lon, z.lat]; mode = 'focus'; document.body.classList.add('globe-front'); go(at(z.lon, z.lat, z.exact ? 70 : 45, .12), 1300); },
    home: function () { focusP = null; document.body.classList.remove('globe-front'); mode = 'home'; go(HOME(), 1100); },
    intro: function () { cur = { r: [-60, -5], k: .3, y: .42 }; dirty = true; mode = 'intro'; go(at(15, 5, .45, .42), 1400, function () { go(HOME(), 1500, function () { mode = 'home'; }); }); }
  };
  size(); NPGlobe.intro();
})();
