/* Numérika Prospect — globe holographique (v10). Terre en WebGL (texture + relief NASA, hors ligne),
   calque 2D par-dessus pour frontières, Bénin, repères, arcs, balise et anneaux. Repli 2D sans WebGL. */
(function () {
  'use strict';
  var d3 = window.d3, GEO = window.NP_GEO, cv = document.getElementById('globe'), gc = document.getElementById('globe-gl');
  if (!d3 || !d3.geoOrthographic || !GEO || !cv || !cv.getContext) { document.body.classList.add('no-globe'); return; }
  var ctx = cv.getContext('2d'), base = document.createElement('canvas'), bctx = base.getContext('2d');
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var proj = d3.geoOrthographic().clipAngle(90).precision(0.4), bpath = d3.geoPath(proj, bctx);
  var grat = d3.geoGraticule10(), sphere = { type: 'Sphere' };
  var benin = { type: 'FeatureCollection', features: GEO.features.filter(function (f) { return f.id === '204'; }) };
  var HUB = [2.41833, 6.36536]; /* centre de Cotonou (GeoNames) */
  /* Lomé, Lagos, Accra, Niamey, Ouagadougou, Abidjan, Abuja : liaisons décoratives */
  var LINKS = [[1.2228, 6.1319], [3.3792, 6.5244], [-0.1870, 5.6037], [2.1098, 13.5116], [-1.5197, 12.3714], [-4.0083, 5.3600], [7.4951, 9.0579]];
  var W = 0, H = 0, M = 0, DPR = 1, GDPR = 1, cur = { r: [-60, -5], k: 0.3, y: 0.42 }, dirty = true, pins = [], drawn = [];
  var focusP = null, focusRoute = '', start = { p: HUB, label: 'Centre de Cotonou' }, onPin = null, tw = null;
  var mode = 'home', screen = 'home', full = false, glow = 0, glowT = 0, lastDraw = 0, lastBase = 0, beacon = null;
  var HOME = function () { return (W >= 960 && W > H * 1.15) ? { r: [-2.3, -7.6], k: 0.38, y: 0.47 } : { r: [-2.3, -7.6], k: 0.52, y: 0.23 }; };
  function setProj(v) { proj.rotate([v.r[0], v.r[1], 0]).scale(v.k * M).translate([W / 2, v.y * H]); }

  /* ---------- WebGL : la Terre en relief (v16).
     Maillage sphérique déplacé par l'altitude (relief NASA exagéré, visible sur le bord du globe), même projection
     orthographique que d3 pour que frontières, repères et plongée restent alignés. Éclairage directionnel qui tourne
     lentement, ombrage du relief au pixel, occlusion, océan spéculaire, atmosphère. Au très fort zoom (relief aplati),
     lancer de rayon exact sur un quad plein écran. Repli 2D sans WebGL. ---------- */
  var gl = null, qp = null, mp = null, U = {}, MU = {}, texOk = 0, mesh = null, hgtData = null, lt = 1, ltT = null;
  var SHADE = [
    'uniform sampler2D tc,tr,tn,tcl;uniform float t,k,g,lt,co,nt;uniform vec3 sun;',
    'const float PI=3.14159265;',
    'const vec3 cy=vec3(.32,.86,1.);',
    'vec3 shade(vec3 nG,vec3 E,vec3 N,vec2 st,float lat,float lon,float z,vec2 q,float px){',
    ' vec3 tex=texture2D(tc,st).rgb;vec3 col=tex;float h=texture2D(tr,st).r;',
    ' vec2 d=vec2(1./2048.,1./1024.);',
    ' float hx=texture2D(tr,st+vec2(d.x,0.)).r,hw=texture2D(tr,st-vec2(d.x,0.)).r,hn=texture2D(tr,st-vec2(0.,d.y)).r,hs=texture2D(tr,st+vec2(0.,d.y)).r;',
    ' float S=7.5*(1.-.6*smoothstep(4.,30.,k));',
    ' vec3 n=normalize(nG-(E*(hx-hw)/max(cos(lat),.25)+N*(hn-hs))*S);',
    ' float m4=(texture2D(tr,st+vec2(6.*d.x,0.)).r+texture2D(tr,st-vec2(6.*d.x,0.)).r+texture2D(tr,st+vec2(0.,6.*d.y)).r+texture2D(tr,st-vec2(0.,6.*d.y)).r)*.25;',
    ' float ao=clamp(1.-(m4-h)*3.2,.55,1.);',
    ' vec3 Ld=sun;float sd=dot(nG,Ld);float day=smoothstep(-.10,.16,sd)*(1.-nt);',
    ' float dif=max(dot(n,Ld),0.);',
    ' float sea=1.-smoothstep(.0,.03,h);',
    ' col=pow(col,vec3(1.08))*vec3(.82,.97,1.08);float lum=dot(col,vec3(.3,.59,.11));',
    ' col=mix(col,vec3(.05,.40,.62)*(.35+lum*1.6),.30);',
    ' vec3 dc=col*(.10+dif*1.15)*ao;',
    ' vec3 hv=normalize(Ld+vec3(0.,0.,1.));dc+=sea*pow(max(dot(nG,hv),0.),60.)*vec3(.55,.85,1.)*.65;',
    ' dc+=(1.-sea)*smoothstep(.05,.6,h)*vec3(.16,.34,.36)*dif;',
    ' float city=pow(clamp((texture2D(tn,st).r-.02)/.55,0.,1.),1.1);',
    /* Nuit (thème sombre) façon Black Marble : terres bleu nuit, océans presque noirs, villes en or */
    ' vec3 nc0=col*.24*vec3(.46,.66,1.)*ao+(1.-sea)*vec3(.015,.035,.06);',
    ' vec3 nc1=(1.-sea)*(vec3(.035,.045,.12)+lum*vec3(.055,.065,.15))*ao+sea*vec3(.005,.01,.03);',
    ' vec3 nc=mix(nc0,nc1,nt)+city*mix(vec3(1.,.74,.40)*1.6,vec3(1.,.84,.58)*2.9,nt);',
    ' col=mix(nc,dc,day);',
    ' col+=vec3(1.,.45,.16)*exp(-pow(sd*14.,2.))*.06*(1.-nt);',
    ' float cl=texture2D(tcl,vec2(fract(st.x+co),st.y)).r*(1.-smoothstep(2.5,10.,k));',
    ' col=mix(col,vec3(.93,.97,1.)*(.05+day*.85),cl*.62*(1.-.75*nt));',
    ' float dg=57.2958*px/max(z,.18);float la=lat*57.2958,lo=lon*57.2958;',
    ' float gl1=abs(fract(la/15.+.5)-.5)*15.,gl2=abs(fract(lo/15.+.5)-.5)*15.*cos(lat);',
    ' float grid=max(1.-smoothstep(0.,dg*1.3,gl1),1.-smoothstep(0.,dg*1.3,gl2))*(1.-smoothstep(2.5,10.,k));',
    ' col+=cy*grid*.06;',
    ' float fk=smoothstep(8.,30.,k);float f1=abs(fract(la*10.+.5)-.5)*.1,f2=abs(fract(lo*10.+.5)-.5)*.1*cos(lat);',
    ' col=mix(col,col*.6,fk);col+=cy*fk*.20*max(1.-smoothstep(0.,dg*1.2,f1),1.-smoothstep(0.,dg*1.2,f2));',
    ' float rim=pow(1.-z,2.4);col+=cy*rim*(.55+.6*g);',
    ' float sw=fract(t*.07)*2.6-1.3;float band=exp(-pow((q.y-sw)*14.,2.));col+=cy*band*.06*(1.-smoothstep(2.5,10.,k));',
    ' col+=cy*g*.16;',
    ' return col*lt;}'
  ].join('\n');
  var HEAD = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';
  /* Quad : atmosphère (toujours) et Terre exacte au très fort zoom */
  var QVS = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
  var QFS = HEAD + SHADE + '\n' + [
    'uniform vec2 c;uniform float R,l0,p0,md;',
    'void main(){',
    ' vec2 q=(gl_FragCoord.xy-c)/R;float r2=dot(q,q),r=sqrt(r2);',
    ' if(r2>1.){float a=pow(clamp(1.-(r-1.)/.17,0.,1.),2.4)*(.55+.45*g)*lt;gl_FragColor=vec4(cy*a,a);return;}',
    ' if(md>.5)discard;',
    ' float z=sqrt(1.-r2);vec3 v=vec3(z,q.x,q.y);float cp=cos(p0),sp=sin(p0);',
    ' float x=v.x*cp+v.z*sp,zz=v.z*cp-v.x*sp;float lon=atan(v.y,x)-l0,lat=asin(clamp(zz,-1.,1.));',
    ' vec2 st=vec2(fract(lon/(2.*PI)+.5),.5-lat/PI);',
    ' float lam=lon+l0;vec3 e=vec3(-sin(lam),cos(lam),0.),nn=vec3(-cos(lam)*sin(lat),-sin(lam)*sin(lat),cos(lat));',
    ' vec3 E=vec3(e.y,e.z*cp+e.x*sp,e.x*cp-e.z*sp),N=vec3(nn.y,nn.z*cp+nn.x*sp,nn.x*cp-nn.z*sp);',
    ' gl_FragColor=vec4(shade(vec3(q,z),E,N,st,lat,lon,z,q,1./R),1.);}'
  ].join('\n');
  /* Maillage : chaque sommet = (longitude, latitude, altitude 0..1) */
  var MVS = [
    'attribute vec3 a;uniform vec2 c,vp;uniform float R,l0,p0,ex;',
    'varying vec2 vst;varying vec3 vP,vE,vN;varying float vla,vlo;',
    'void main(){',
    ' float lam=a.x+l0,ph=a.y,cph=cos(ph),c0=cos(p0),s0=sin(p0);',
    ' vec3 v=vec3(cos(lam)*cph,sin(lam)*cph,sin(ph));',
    ' vec3 P=vec3(v.y,v.z*c0+v.x*s0,v.x*c0-v.z*s0);',
    ' vec3 e=vec3(-sin(lam),cos(lam),0.),n=vec3(-cos(lam)*sin(ph),-sin(lam)*sin(ph),cph);',
    ' vE=vec3(e.y,e.z*c0+e.x*s0,e.x*c0-e.z*s0);vN=vec3(n.y,n.z*c0+n.x*s0,n.x*c0-n.z*s0);',
    ' float r=1.+a.z*ex;vec2 s=c+R*r*P.xy;',
    ' gl_Position=vec4(s/vp*2.-1.,-P.z*r*.5,1.);',
    ' vst=vec2(a.x/6.2831853+.5,.5-a.y/3.14159265);vP=P;vla=a.y;vlo=a.x;}'
  ].join('\n');
  var MFS = HEAD + SHADE + '\n' + [
    'uniform float Rf;varying vec2 vst;varying vec3 vP,vE,vN;varying float vla,vlo;',
    'void main(){vec3 nG=normalize(vP);',
    ' gl_FragColor=vec4(shade(nG,normalize(vE),normalize(vN),vst,vla,vlo,max(nG.z,0.),nG.xy,1./Rf),1.);}'
  ].join('\n');
  function compile(vs, fs) {
    function sh(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
    var p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link'); return p;
  }
  var qbuf = null;
  function initGL() {
    if (!gc) return;
    try { gl = gc.getContext('webgl', { alpha: true, antialias: true, depth: true, premultipliedAlpha: true, powerPreference: 'default' }); } catch (e) { gl = null; }
    if (!gl) return;
    try { qp = compile(QVS, QFS); } catch (e) { if (window.console) console.warn('globe GL', e); gl = null; return; }
    try { mp = compile(MVS, MFS); } catch (e) { if (window.console) console.warn('globe relief', e); mp = null; }
    qbuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, qbuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    ['tc', 'tr', 'tn', 'tcl', 'c', 'R', 'l0', 'p0', 't', 'k', 'g', 'lt', 'md', 'co', 'sun', 'nt'].forEach(function (n) { U[n] = gl.getUniformLocation(qp, n); });
    if (mp) ['tc', 'tr', 'tn', 'tcl', 'c', 'vp', 'R', 'l0', 'p0', 't', 'k', 'g', 'lt', 'ex', 'Rf', 'co', 'sun', 'nt'].forEach(function (n) { MU[n] = gl.getUniformLocation(mp, n); });
    gl.useProgram(qp); gl.uniform1i(U.tc, 0); gl.uniform1i(U.tr, 1); gl.uniform1i(U.tn, 2); gl.uniform1i(U.tcl, 3);
    if (mp) { gl.useProgram(mp); gl.uniform1i(MU.tc, 0); gl.uniform1i(MU.tr, 1); gl.uniform1i(MU.tn, 2); gl.uniform1i(MU.tcl, 3); }
    [['tex/earth-color.jpg', 0], ['tex/earth-relief.jpg', 1], ['tex/earth-night.jpg', 2], ['tex/clouds.jpg', 3]].forEach(function (s) {
      var img = new Image();
      img.onload = function () {
        if (!gl) return; var tx = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + s[1]); gl.bindTexture(gl.TEXTURE_2D, tx);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        if (s[1] === 1 && mp) try { buildMesh(img); } catch (e) { if (window.console) console.warn('globe mesh', e); mesh = null; }
        texOk++; if (texOk === 4) { document.body.classList.add('globe-gl'); dirty = true; kick(); }
      };
      img.onerror = function () { gl = null; document.body.classList.remove('globe-gl'); dirty = true; kick(); };
      img.src = s[0];
    });
  }
  /* Sphère 288 × 144 segments ; altitude lue sur une copie réduite du relief (déjà lissée par la réduction) */
  function buildMesh(img) {
    var SW = 512, SH = 256, cvs = document.createElement('canvas'); cvs.width = SW; cvs.height = SH;
    var x2 = cvs.getContext('2d'); x2.drawImage(img, 0, 0, SW, SH); hgtData = x2.getImageData(0, 0, SW, SH).data;
    var NX = 288, NY = 144, v = new Float32Array((NX + 1) * (NY + 1) * 3), i = 0, x, y;
    for (y = 0; y <= NY; y++) {
      var lat = Math.PI / 2 - Math.PI * y / NY, py = Math.min(SH - 1, Math.round(y / NY * (SH - 1)));
      for (x = 0; x <= NX; x++) {
        var lon = -Math.PI + 2 * Math.PI * x / NX, pxx = Math.min(SW - 1, Math.round(x / NX * (SW - 1)));
        v[i++] = lon; v[i++] = lat; v[i++] = hgtData[(py * SW + pxx) * 4] / 255;
      }
    }
    var idx = new Uint16Array(NX * NY * 6), j = 0;
    for (y = 0; y < NY; y++) for (x = 0; x < NX; x++) {
      var a0 = y * (NX + 1) + x, b0 = a0 + NX + 1;
      idx[j++] = a0; idx[j++] = b0; idx[j++] = a0 + 1; idx[j++] = a0 + 1; idx[j++] = b0; idx[j++] = b0 + 1;
    }
    var vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    var ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    mesh = { vb: vb, ib: ib, n: idx.length };
  }
  function glReady() { return gl && texOk === 4; }
  /* Relief exagéré à l'échelle du globe, aplati en zoomant (au sol il fausserait la position des repères) */
  function relief() { return 0.045 * (1 - Math.min(1, Math.max(0, (cur.k - 1.1) / 4.5))); }
  /* Soleil réel : point subsolaire d'après l'heure UTC et la saison, ramené dans le repère de l'écran */
  function sunVec(r) {
    if (document.documentElement.classList.contains('theme-light')) return [-.36, .44, .82]; /* thème clair : la Terre en plein jour, jamais confondue avec le fond */
    var d = new Date(), y0 = Date.UTC(d.getUTCFullYear(), 0, 0), doy = (d.getTime() - y0) / 864e5;
    var dec = -23.44 * Math.cos(2 * Math.PI * (doy + 10) / 365) * Math.PI / 180;
    var uh = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
    var lam = ((12 - uh) * 15 + r[0]) * Math.PI / 180, p0 = r[1] * Math.PI / 180, c0 = Math.cos(p0), s0 = Math.sin(p0);
    var vx = Math.cos(dec) * Math.cos(lam), vy = Math.cos(dec) * Math.sin(lam), vz = Math.sin(dec);
    return [vy, vz * c0 + vx * s0, vx * c0 - vz * s0];
  }
  function drawGL(now) {
    var t = proj.translate(), s = proj.scale(), r = proj.rotate(), cx = t[0] * GDPR, cyy = gc.height - t[1] * GDPR, R = s * GDPR, tt = (now / 1000) % 1000;
    if (ltT) { var e = Math.min(1, (now - ltT.t0) / ltT.ms); lt = ltT.a + (ltT.b - ltT.a) * (e * e * (3 - 2 * e)); if (e >= 1) ltT = null; }
    gl.viewport(0, 0, gc.width, gc.height); gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    var nite = document.documentElement.classList.contains('theme-light') ? 0 : 1;
    var useMesh = mesh && mp && cur.k < 10, sv = sunVec(r), co = reduce ? 0 : (now / 1000 * 0.0009) % 1;
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(qp); gl.bindBuffer(gl.ARRAY_BUFFER, qbuf);
    var qa = gl.getAttribLocation(qp, 'a'); gl.enableVertexAttribArray(qa); gl.vertexAttribPointer(qa, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(U.c, cx, cyy); gl.uniform1f(U.R, R); gl.uniform1f(U.l0, r[0] * Math.PI / 180); gl.uniform1f(U.p0, r[1] * Math.PI / 180);
    gl.uniform1f(U.t, tt); gl.uniform1f(U.k, cur.k); gl.uniform1f(U.g, glow); gl.uniform1f(U.lt, lt); gl.uniform1f(U.md, useMesh ? 1 : 0); gl.uniform1f(U.co, co); gl.uniform3f(U.sun, sv[0], sv[1], sv[2]); gl.uniform1f(U.nt, nite);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (!useMesh) return;
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS);
    gl.useProgram(mp); gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vb); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ib);
    var ma = gl.getAttribLocation(mp, 'a'); gl.enableVertexAttribArray(ma); gl.vertexAttribPointer(ma, 3, gl.FLOAT, false, 0, 0);
    gl.uniform2f(MU.c, cx, cyy); gl.uniform2f(MU.vp, gc.width, gc.height); gl.uniform1f(MU.R, R);
    gl.uniform1f(MU.l0, r[0] * Math.PI / 180); gl.uniform1f(MU.p0, r[1] * Math.PI / 180);
    gl.uniform1f(MU.t, tt); gl.uniform1f(MU.k, cur.k); gl.uniform1f(MU.g, glow); gl.uniform1f(MU.lt, lt); gl.uniform1f(MU.ex, relief()); gl.uniform1f(MU.Rf, R); gl.uniform1f(MU.co, co); gl.uniform3f(MU.sun, sv[0], sv[1], sv[2]); gl.uniform1f(MU.nt, nite);
    gl.drawElements(gl.TRIANGLES, mesh.n, gl.UNSIGNED_SHORT, 0);
  }

  function size() {
    DPR = Math.min(2, window.devicePixelRatio || 1); GDPR = Math.min(1.5, DPR); W = innerWidth; H = innerHeight; M = Math.min(W, H);
    cv.width = base.width = Math.round(W * DPR); cv.height = base.height = Math.round(H * DPR);
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    if (gc) { gc.width = Math.round(W * GDPR); gc.height = Math.round(H * GDPR); gc.style.width = W + 'px'; gc.style.height = H + 'px'; }
    if (mode === 'home' && screen === 'home' && !full && !tw) cur = HOME();
    dirty = true;
  }
  /* Calque fixe (redessiné seulement quand la vue change) */
  function drawBase() {
    setProj(cur); var c = bctx, k = proj.scale(), t = proj.translate(), g3 = glReady();
    c.setTransform(DPR, 0, 0, DPR, 0, 0); c.clearRect(0, 0, W, H);
    if (!g3) { /* repli 2D */
      var g = c.createRadialGradient(t[0] - k * .35, t[1] - k * .4, k * .1, t[0], t[1], k * 1.25);
      g.addColorStop(0, 'rgba(70,140,220,.0)'); g.addColorStop(.8, 'rgba(60,170,255,.10)'); g.addColorStop(1, 'rgba(60,170,255,0)');
      c.fillStyle = g; c.beginPath(); c.arc(t[0], t[1], k * 1.25, 0, 7); c.fill();
      var o = c.createRadialGradient(t[0] - k * .3, t[1] - k * .35, k * .05, t[0], t[1], k);
      o.addColorStop(0, '#163e6e'); o.addColorStop(.6, '#0c2546'); o.addColorStop(1, '#06122a');
      c.beginPath(); bpath(sphere); c.fillStyle = o; c.fill();
      c.beginPath(); bpath(grat); c.strokeStyle = 'rgba(120,200,255,.07)'; c.lineWidth = .6; c.stroke();
      c.beginPath(); bpath(GEO); c.fillStyle = 'rgba(40,190,170,.20)'; c.fill();
    }
    c.beginPath(); bpath(GEO); c.strokeStyle = g3 ? 'rgba(140,235,255,.26)' : 'rgba(120,255,230,.42)'; c.lineWidth = .7; c.stroke();
    c.beginPath(); bpath(benin); c.fillStyle = g3 ? 'rgba(160,145,255,.18)' : 'rgba(150,135,255,.42)'; c.fill();
    c.shadowColor = '#a99bff'; c.shadowBlur = 10; c.strokeStyle = '#a99bff'; c.lineWidth = 1.3; c.stroke(); c.shadowBlur = 0;
    if (!g3) { c.beginPath(); bpath(sphere); c.strokeStyle = 'rgba(110,210,255,.35)'; c.lineWidth = 1.2; c.stroke(); }
    dirty = false; lastBase = performance.now();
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
    ctx.strokeStyle = 'rgba(120,230,255,.28)'; ctx.lineWidth = 1; ctx.stroke();
    var f = ((now / 2200) + t0) % 1, j = Math.floor(f * 24), q = pts[j];
    if (q) { ctx.beginPath(); ctx.arc(q[0], q[1], 2.2, 0, 7); ctx.fillStyle = 'rgba(190,250,255,.95)'; ctx.shadowColor = '#7fe9ff'; ctx.shadowBlur = 12; ctx.fill(); ctx.shadowBlur = 0; }
  }
  /* Arc du point de départ au prospect, tracé à l'écran pour rester visible même sur quelques kilomètres */
  function route(now) {
    if (!vis(start.p) || !vis(focusP)) return;
    var a = proj(start.p), b = proj(focusP), dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy); if (L < 4) return;
    var h = Math.max(18, L * .45), cx = (a[0] + b[0]) / 2, cy2 = Math.min(a[1], b[1]) - h;
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.quadraticCurveTo(cx, cy2, b[0], b[1]);
    var gr = ctx.createLinearGradient(a[0], a[1], b[0], b[1]); gr.addColorStop(0, 'rgba(243,201,122,.85)'); gr.addColorStop(1, 'rgba(127,233,255,.95)');
    ctx.strokeStyle = gr; ctx.lineWidth = 2; ctx.shadowColor = '#7fe9ff'; ctx.shadowBlur = 10; ctx.stroke(); ctx.shadowBlur = 0;
    var f = (now / 1600) % 1, u = 1 - f, px = u * u * a[0] + 2 * u * f * cx + f * f * b[0], py = u * u * a[1] + 2 * u * f * cy2 + f * f * b[1];
    ctx.beginPath(); ctx.arc(px, py, 3, 0, 7); ctx.fillStyle = '#e9fbff'; ctx.shadowColor = '#7fe9ff'; ctx.shadowBlur = 14; ctx.fill(); ctx.shadowBlur = 0;
    ctx.beginPath(); ctx.arc(a[0], a[1], 4, 0, 7); ctx.fillStyle = '#a99bff'; ctx.fill();
  }
  /* Anneaux de scan autour du globe (moitié arrière masquée par la sphère) */
  function rings(now) {
    var t = proj.translate(), R = proj.scale(); if (R > Math.max(W, H) * 1.2) return;
    [[1.22, .30, -.32, 1, .5], [1.36, .44, .2, -1, .3]].forEach(function (g, i) {
      var off = g[3] * now / (40 + i * 25);
      ctx.save(); ctx.translate(t[0], t[1]); ctx.rotate(g[2]);
      ctx.setLineDash([R * .06, R * .035]); ctx.lineDashOffset = off; ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(127,233,255,' + g[4] + ')';
      ctx.beginPath(); ctx.ellipse(0, 0, R * g[0], R * g[1], 0, 0, Math.PI); ctx.stroke(); /* devant */
      ctx.restore();
      ctx.save(); ctx.translate(t[0], t[1]); ctx.beginPath(); ctx.rect(-W * 2, -H * 2, W * 4, H * 4); ctx.arc(0, 0, R, 0, 7, true); ctx.clip('evenodd');
      ctx.rotate(g[2]); ctx.setLineDash([R * .06, R * .035]); ctx.lineDashOffset = off; ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(127,233,255,' + g[4] * .5 + ')';
      ctx.beginPath(); ctx.ellipse(0, 0, R * g[0], R * g[1], 0, Math.PI, Math.PI * 2); ctx.stroke(); /* derrière */
      ctx.restore();
    });
  }
  /* ---------- Effets (v16) : onde à chaque appel, anneau des paliers, nom du pays touché ---------- */
  var pulses = [], halo = null, ctry = null, CN = window.NP_COUNTRIES || [];
  function ease(x) { return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }
  function drawPulses(now) {
    pulses = pulses.filter(function (q) { return now - q.t0 < 2900; });
    pulses.forEach(function (q) {
      var e = (now - q.t0) / 1400, a0 = start.p;
      if (e < 1 && vis(a0) && vis(q.b)) { /* l'onde part de Cotonou (ou de ta position) vers le prospect */
        var a = proj(a0), b = proj(q.b), L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (L > 3) {
          var h = Math.max(16, L * .4), cx = (a[0] + b[0]) / 2, cy2 = Math.min(a[1], b[1]) - h, f = ease(Math.min(1, e)), u = 1 - f;
          var px = u * u * a[0] + 2 * u * f * cx + f * f * b[0], py = u * u * a[1] + 2 * u * f * cy2 + f * f * b[1];
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.quadraticCurveTo(cx, cy2, b[0], b[1]); ctx.strokeStyle = q.c + '55'; ctx.lineWidth = 1.2; ctx.stroke();
          ctx.beginPath(); ctx.arc(px, py, 3.4, 0, 7); ctx.fillStyle = '#fff'; ctx.shadowColor = q.c; ctx.shadowBlur = 16; ctx.fill(); ctx.shadowBlur = 0;
        }
      }
      var r2 = (now - q.t0 - 1000) / 1900;
      if (r2 > 0 && r2 < 1 && vis(q.b)) { var t = proj(q.b); [0, .3].forEach(function (o) { var x = r2 - o; if (x <= 0) return; ctx.beginPath(); ctx.arc(t[0], t[1], 4 + x * 34, 0, 7); ctx.strokeStyle = q.c; ctx.globalAlpha = Math.max(0, 1 - x); ctx.lineWidth = 2; ctx.stroke(); ctx.globalAlpha = 1; }); }
    });
  }
  /* Anneau de lumière qui fait une fois le tour de la Terre (paliers d'appels) */
  function drawHalo(now) {
    if (!halo) return; var e = (now - halo.t0) / 2600; if (e > 1.3) { halo = null; return; }
    var t = proj.translate(), R = proj.scale() * 1.16, tilt = -.28, ry = .30, sweep = Math.min(1, ease(Math.min(1, e))) * Math.PI * 2, fade = e > 1 ? 1 - (e - 1) / .3 : 1;
    ctx.save(); ctx.translate(t[0], t[1]); ctx.rotate(tilt); ctx.globalAlpha = Math.max(0, fade);
    for (var i = 0; i < 64; i++) {
      var a1 = Math.PI / 2 + sweep * i / 64, a2 = Math.PI / 2 + sweep * (i + 1) / 64, back = Math.sin((a1 + a2) / 2) < 0;
      ctx.beginPath(); ctx.ellipse(0, 0, R, R * ry, 0, a1, a2); ctx.strokeStyle = back ? 'rgba(160,240,255,.25)' : 'rgba(190,250,255,.95)'; ctx.lineWidth = back ? 1.5 : 3;
      ctx.shadowColor = '#7fe9ff'; ctx.shadowBlur = back ? 0 : 14; ctx.stroke();
    }
    if (e < 1) { var ah = Math.PI / 2 + sweep; ctx.beginPath(); ctx.arc(Math.cos(ah) * R, Math.sin(ah) * R * ry, 5, 0, 7); ctx.fillStyle = '#fff'; ctx.shadowColor = '#bff7ff'; ctx.shadowBlur = 24; ctx.fill(); }
    ctx.restore(); ctx.shadowBlur = 0;
  }
  function drawCountry(now) {
    if (!ctry) return; var e = (now - ctry.t0) / 3600; if (e > 1) { ctry = null; dirty = true; return; }
    var a = e < .1 ? e / .1 : e > .8 ? (1 - e) / .2 : 1;
    ctx.save(); ctx.globalAlpha = a; ctx.font = '800 15px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    var w = ctx.measureText(ctry.name).width + 28, x = W / 2, y = Math.max(70, H * .16);
    ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x - w / 2, y - 17, w, 34, 17); else ctx.rect(x - w / 2, y - 17, w, 34);
    ctx.fillStyle = 'rgba(8,24,44,.82)'; ctx.fill(); ctx.strokeStyle = 'rgba(127,233,255,.6)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#dff8ff'; ctx.fillText(ctry.name, x, y + .5); ctx.restore();
  }
  function countryName(f) {
    var c = CN.find(function (x) { return x[0] === String(f.id).padStart(3, '0'); }); if (!c) return '';
    try { if (window.NPPrefs && NPPrefs.lang && NPPrefs.lang() === 'en' && Intl.DisplayNames) return new Intl.DisplayNames(['en'], { type: 'region' }).of(c[1]); } catch (x) {}
    return c[5];
  }
  /* Toucher un pays : le globe y plonge et affiche son nom (partout sur la planète) */
  function flyCountry(x, y) {
    var ll = proj.invert([x, y]); if (!ll || !vis(ll)) return false;
    var f = GEO.features.find(function (g) { return d3.geoContains(g, ll); }); if (!f) return false;
    var c = d3.geoCentroid(f), b = d3.geoBounds(f), rad = Math.max(d3.geoDistance(c, b[0]), d3.geoDistance(c, b[1]), .02);
    var k = Math.max(.8, Math.min(30, .55 / Math.sin(Math.min(rad, 1.4))));
    ctry = { name: countryName(f), t0: performance.now(), f: f }; dirty = true;
    mode = 'free'; if (full) { /* reste en plein écran */ }
    var toMap = function () { if (window.NPMap && !NPMap.isOpen() && mode !== 'focus') NPMap.open({ lon: c[0], lat: c[1], zoom: mapZoom(k), bounds: b, y: cur.y }); };
    if (cur.k > 3 && d3.geoDistance(c, proj.invert([W / 2, cur.y * H]) || c) > .3 && !reduce) go({ r: cur.r.slice(), k: 1.1, y: cur.y }, 500, function () { go(at(c[0], c[1], k, full ? .46 : cur.y), 1100, toMap); });
    else go(at(c[0], c[1], k, full ? .46 : cur.y), 1100, toMap);
    return true;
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
  function wrap(a, b) { var d = b - a; d = ((d + 180) % 360 + 360) % 360 - 180; return a + d; }
  function frame(now) {
    raf = 0;
    if (paused) return;
    if (document.body.classList.contains('pre-entry')) { setTimeout(kick, 400); return; } /* caché derrière l'ouverture : rien à dessiner */
    var idle = !tw && !drag && !full && mode !== 'focus';
    if (idle && now - lastDraw < (screen !== 'home' ? (glReady() ? 60 : 125) : (glReady() ? 0 : 45))) { loop(); return; } /* écrans de travail : juste une présence ; sans 3D, moins d'images */
    var dt = Math.min(.25, (now - (lastDraw || now)) / 1000); lastDraw = now;
    if (tw) {
      var e = Math.min(1, (now - tw.t0) / tw.ms), s = e < .5 ? 4 * e * e * e : 1 - Math.pow(-2 * e + 2, 3) / 2;
      cur = { r: [tw.a.r[0] + (tw.b.r[0] - tw.a.r[0]) * s, tw.a.r[1] + (tw.b.r[1] - tw.a.r[1]) * s], k: Math.exp(Math.log(tw.a.k) + (Math.log(tw.b.k) - Math.log(tw.a.k)) * s - tw.dip * Math.sin(Math.PI * s)), y: tw.a.y + (tw.b.y - tw.a.y) * s };
      dirty = true; if (e >= 1) { var nx = tw.next; tw = null; if (nx) nx(); }
    } else if (idle && mode === 'home' && !reduce && glReady()) { cur.r[0] -= (screen === 'home' ? .7 : .35) * dt; if (now - lastBase > (glReady() ? 66 : 110)) dirty = true; } /* rotation lente : les contours suivent à ~15 images/s, invisible à l'œil */
    glow = glowT ? Math.max(0, 1 - (now - glowT) / 1800) : 0;
    if (dirty) drawBase(); else setProj(cur);
    if (glReady()) drawGL(now);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.clearRect(0, 0, W, H); ctx.drawImage(base, 0, 0, W, H);
    var pulse = (Math.sin(now / 420) + 1) / 2;
    rings(now); drawHalo(now);
    if (cur.k < 6) LINKS.forEach(function (b, i) { arc(HUB, b, i / LINKS.length, now); });
    drawn = groups();
    drawn.forEach(function (g) {
      var big = g.items.length > 1, r = big ? 9 + Math.min(6, Math.sqrt(g.items.length) * 2) : 5;
      var color = g.items[0].color || '#8b909a';
      ctx.beginPath(); ctx.arc(g.x, g.y, r + 6 + pulse * 6, 0, 7); ctx.strokeStyle = color + '88'; ctx.lineWidth = 1.4; ctx.stroke();
      if (big) {
        ctx.beginPath(); ctx.arc(g.x, g.y, r, 0, 7); ctx.fillStyle = 'rgba(7,13,24,.94)'; ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1; ctx.stroke();
        g.items.slice(0, 16).forEach(function (item, i) {
          var a = -Math.PI / 2 + (Math.PI * 2 * i / Math.min(g.items.length, 16));
          ctx.beginPath(); ctx.arc(g.x + Math.cos(a) * r * .57, g.y + Math.sin(a) * r * .57, 2.8, 0, 7);
          ctx.fillStyle = item.color || '#8b909a'; ctx.shadowColor = item.color || '#8b909a'; ctx.shadowBlur = 7; ctx.fill(); ctx.shadowBlur = 0;
        });
        ctx.fillStyle = '#fff'; ctx.font = '700 9px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(g.n), g.x, g.y + .5);
      } else {
        if (g.items[0].status === 'client' || g.items[0].status === 'paye') { /* client converti : point lumineux permanent */
          var rg = ctx.createRadialGradient(g.x, g.y, 0, g.x, g.y, 26); rg.addColorStop(0, color + 'cc'); rg.addColorStop(.35, color + '44'); rg.addColorStop(1, color + '00');
          ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(g.x, g.y, 26, 0, 7); ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(g.x - 11, g.y); ctx.lineTo(g.x + 11, g.y); ctx.moveTo(g.x, g.y - 11); ctx.lineTo(g.x, g.y + 11); ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(g.x, g.y, r, 0, 7); ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 15; ctx.fill(); ctx.shadowBlur = 0;
        ctx.beginPath(); ctx.arc(g.x, g.y, 1.6, 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
        if (cur.k > 12) { ctx.font = '600 12px system-ui,sans-serif'; ctx.fillStyle = 'rgba(236,237,240,.9)'; ctx.textAlign = 'left'; ctx.fillText(g.items[0].name || g.items[0].label, g.x + r + 6, g.y); }
      }
    });
    drawPulses(now); drawCountry(now);
    beacon = null;
    if (focusP && vis(focusP)) {
      if (!tw) route(now);
      var f = proj(focusP), bh = 46;
      var lg = ctx.createLinearGradient(0, f[1] - bh, 0, f[1]); lg.addColorStop(0, 'rgba(127,233,255,0)'); lg.addColorStop(1, 'rgba(127,233,255,.9)');
      ctx.fillStyle = lg; ctx.fillRect(f[0] - 1.5, f[1] - bh, 3, bh);
      [0, .5].forEach(function (o) { var ph = ((now / 1400) + o) % 1; ctx.beginPath(); ctx.arc(f[0], f[1], 6 + ph * 26, 0, 7); ctx.strokeStyle = 'rgba(127,233,255,' + (.9 - ph * .9) + ')'; ctx.lineWidth = 2; ctx.stroke(); });
      ctx.beginPath(); ctx.arc(f[0], f[1], 6, 0, 7); ctx.fillStyle = '#7fe9ff'; ctx.shadowColor = '#7fe9ff'; ctx.shadowBlur = 18; ctx.fill(); ctx.shadowBlur = 0;
      beacon = { x: f[0], y: f[1] };
      if (focusRoute && !tw) {
        var txt = 'Itinéraire  ›'; ctx.font = '700 12px system-ui,sans-serif'; var pw = ctx.measureText(txt).width + 22, px = Math.min(W - pw - 8, f[0] + 16), py = f[1] - bh - 4;
        ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(px, py, pw, 26, 13); else ctx.rect(px, py, pw, 26);
        ctx.fillStyle = 'rgba(8,30,48,.82)'; ctx.fill(); ctx.strokeStyle = 'rgba(127,233,255,.8)'; ctx.lineWidth = 1; ctx.stroke();
        ctx.fillStyle = '#bff4ff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(txt, px + 11, py + 13.5);
        beacon.pill = [px, py, pw, 26];
      }
    }
    loop();
  }
  function loop() {
    if (document.hidden || reduce || raf) return;
    if (tw || drag || focusP || full || mode === 'home' || glow > 0 || pulses.length || halo || ctry) raf = requestAnimationFrame(frame);
  }
  var raf = 0, paused = false; function kick() { if (!raf && !paused) raf = requestAnimationFrame(frame); }
  /* Au-delà d'un certain zoom, la carte détaillée prend le relais (s'il y a du réseau) */
  var MAPK = 2.2; /* dès que le globe remplit l'écran, la carte prend le relais (globe MapLibre, même taille) */
  function mapZoom(k) { return Math.log(2 * Math.PI * k * M / 512) / Math.LN2; }
  function maybeMap() {
    if (cur.k < MAPK || !window.NPMap || NPMap.isOpen() || mode === 'intro') return;
    if (NPMap.open({ lon: -cur.r[0], lat: -cur.r[1], zoom: mapZoom(cur.k), y: cur.y })) { drag = null; ptrs = {}; tw = null; }
  }
  function go(b, ms, next, dip) {
    b = { r: [wrap(cur.r[0], b.r[0]), b.r[1]], k: b.k, y: b.y };
    if (reduce || !ms) { cur = b; dirty = true; tw = null; if (next) next(); kick(); return; }
    tw = { a: { r: cur.r.slice(), k: cur.k, y: cur.y }, b: b, t0: performance.now(), ms: ms, next: next, dip: dip || 0 }; kick();
  }
  function at(lon, lat, k, y) { return { r: [-lon, -lat], k: k, y: y }; }
  function hitBeacon(x, y) {
    if (!beacon || !focusRoute) return false;
    var p = beacon.pill, inPill = p && x >= p[0] - 6 && x <= p[0] + p[2] + 6 && y >= p[1] - 6 && y <= p[1] + p[3] + 6;
    if (inPill || Math.hypot(x - beacon.x, y - beacon.y) < 30) { window.open(focusRoute, '_blank', 'noopener'); return true; }
    return false;
  }

  /* ---------- Toucher : glisser = tourner, pincer/molette = zoomer, toucher un repère = ouvrir la zone ---------- */
  var drag = null, ptrs = {};
  function dragStart(e, cap) {
    ptrs[e.pointerId] = [e.clientX, e.clientY]; if (cap) { try { cv.setPointerCapture(e.pointerId); } catch (x) {} }
    var ids = Object.keys(ptrs);
    if (ids.length === 2) { tw = null; var a = ptrs[ids[0]], b = ptrs[ids[1]]; drag = { pinch: Math.hypot(a[0] - b[0], a[1] - b[1]), k: cur.k, moved: 9 }; }
    else drag = { x: e.clientX, y: e.clientY, r: cur.r.slice(), moved: 0, soft: !cap };
  }
  function dragMove(e) {
    if (!drag || !ptrs[e.pointerId]) return; ptrs[e.pointerId] = [e.clientX, e.clientY]; var ids = Object.keys(ptrs);
    if (drag.pinch && ids.length === 2) { var a = ptrs[ids[0]], b = ptrs[ids[1]]; cur.k = Math.max(.35, Math.min(140, drag.k * Math.hypot(a[0] - b[0], a[1] - b[1]) / drag.pinch)); if (mode !== 'focus') mode = 'free'; dirty = true; kick(); maybeMap(); return; }
    if (drag.pinch) return;
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
    if (drag.moved < 6) return;
    if (drag.soft) { /* zone vide d'un écran : seul un geste horizontal tourne le globe, le vertical garde le défilement */
      if (!drag.ok) { if (Math.abs(dx) < Math.abs(dy) * 1.3) { drag = null; delete ptrs[e.pointerId]; return; } drag.ok = true; }
      dy = 0;
    }
    tw = null; if (mode !== 'focus') mode = 'free';
    cur.r[0] = drag.r[0] + dx * 57.3 / (cur.k * M); cur.r[1] = Math.max(-80, Math.min(80, drag.r[1] - dy * 57.3 / (cur.k * M)));
    dirty = true; kick();
  }
  function up(e) {
    var d = drag; delete ptrs[e.pointerId]; if (Object.keys(ptrs).length) return; drag = null;
    if (!d || d.moved >= 6 || d.soft) return;
    if (hitBeacon(e.clientX, e.clientY)) return;
    var hit = null, best = 26;
    drawn.forEach(function (g) { var dd = Math.hypot(g.x - e.clientX, g.y - e.clientY); if (dd < best) { best = dd; hit = g; } });
    if (!hit) { flyCountry(e.clientX, e.clientY); return; }
    if (hit.items.length > 1 && onPin) { if (full) toggleFull(false); onPin(hit.items.map(function (p) { return p.label; })); }
    else if (hit.items.length > 1) { var p = proj.invert([hit.x, hit.y]); mode = 'free'; go(at(p[0], p[1], Math.min(140, cur.k * 5), cur.y), 900, maybeMap); }
    else if (onPin) { if (full) toggleFull(false); onPin(hit.items[0].label); }
  }
  cv.addEventListener('pointerdown', function (e) { dragStart(e, true); });
  cv.addEventListener('pointermove', dragMove);
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', function (e) { delete ptrs[e.pointerId]; drag = null; });
  cv.addEventListener('wheel', function (e) { e.preventDefault(); tw = null; if (mode !== 'focus') mode = 'free'; cur.k = Math.max(.35, Math.min(140, cur.k * Math.exp(-e.deltaY * .0015))); dirty = true; kick(); maybeMap(); }, { passive: false });
  /* Zones vides des écrans (hors accueil) : glissé horizontal = rotation, sans gêner boutons ni défilement */
  var BUSY = 'button,a,input,select,textarea,label,summary,[data-open],[data-hw],[data-log],[data-act],[data-goto],[data-stat],.card,.chips,.bottom,.sheet,#globeBtn,[contenteditable]';
  document.addEventListener('pointerdown', function (e) {
    if (e.target === cv || full || screen === 'home' || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (!e.target.closest || e.target.closest(BUSY) || !e.target.closest('#app')) return;
    dragStart(e, false);
  });
  document.addEventListener('pointermove', function (e) { if (drag && drag.soft) dragMove(e); });
  document.addEventListener('pointerup', function (e) { if (drag && drag.soft) up(e); });
  document.addEventListener('pointercancel', function (e) { if (drag && drag.soft) { delete ptrs[e.pointerId]; drag = null; } });

  /* ---------- Plein écran d'exploration ---------- */
  var btn = document.createElement('button');
  btn.id = 'globeBtn'; btn.type = 'button'; btn.setAttribute('aria-label', 'Explorer le globe en plein écran'); btn.setAttribute('aria-pressed', 'false');
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><ellipse cx="12" cy="12" rx="4" ry="9" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3.5 9h17M3.5 15h17" stroke="currentColor" stroke-width="1.3"/></svg>';
  var before = null;
  function toggleFull(on) {
    full = on; document.body.classList.toggle('globe-full', on); btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('aria-label', on ? "Revenir à l'application" : 'Explorer le globe en plein écran');
    if (on) { before = { r: cur.r.slice(), k: cur.k, y: cur.y }; mode = 'free'; go({ r: cur.r.slice(), k: Math.max(.62, Math.min(cur.k, 3)), y: .46 }, 700); }
    else { mode = 'home'; go(screen === 'home' ? HOME() : (before || HOME()), 700); }
    kick();
  }
  btn.addEventListener('click', function () { toggleFull(!full); });

  /* La 3D (textures, relief) se prépare quand le téléphone souffle, pour ne pas freiner l'ouverture */
  if (window.requestIdleCallback) requestIdleCallback(initGL, { timeout: 1800 }); else setTimeout(initGL, 600);
  size();
  addEventListener('resize', function () { size(); kick(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) kick(); });
  window.NPGlobe = {
    setPins: function (list) { pins = (list || []).filter(function (p) { return p.lat != null; }); kick(); if (window.NPMap) NPMap.refresh(); },
    onPin: function (fn) { onPin = fn; },
    getPins: function () { return pins.slice(); },
    arrive: function (ms) { if (reduce || full || mode === 'focus' || tw) return; var b = { r: cur.r.slice(), k: cur.k, y: cur.y }; cur = { r: [cur.r[0] + 14, cur.r[1] + 3], k: cur.k * .8, y: cur.y }; dirty = true; go(b, ms || 1200); },
    pick: function (label) { if (onPin) onPin(label); },
    pause: function (on) { paused = !!on; if (!on) { dirty = true; kick(); } },
    /* Retour de la carte : le globe reprend au même endroit puis recule doucement */
    fromMap: function (v) {
      paused = false; if (full) toggleFull(false);
      var k = Math.min(MAPK * .9, Math.max(.35, 512 * Math.pow(2, v.zoom) / (2 * Math.PI * M)));
      tw = null; mode = 'home'; cur = { r: [-v.lon, -v.lat], k: k, y: cur.y }; dirty = true; kick();
    },
    /* écran courant : home = veille qui tourne ; today/list/who = atténué ; stats/data = figé */
    screen: function (tab) {
      if (full) toggleFull(false);
      if (mode === 'free') mode = 'home';
      screen = tab === 'home' ? 'home' : (tab === 'stats' || tab === 'data') ? 'still' : 'list';
      document.body.classList.toggle('globe-dim', screen !== 'home'); kick();
    },
    setStart: function (p, label) { start = p ? { p: p, label: label || 'Ma position' } : { p: HUB, label: 'Centre de Cotonou' }; kick(); },
    tapAt: function (x, y) { return hitBeacon(x, y); },
    focus: function (z) {
      if (!z || z.lat == null) { focusP = null; focusRoute = ''; return; }
      if (window.NPMap && NPMap.isOpen()) { NPMap.flyTo(z.lon, z.lat, z.exact ? 16 : 13); return; }
      if (full) toggleFull(false);
      focusP = [z.lon, z.lat]; focusRoute = z.route || ''; mode = 'focus'; glowT = performance.now();
      document.body.classList.add('globe-front');
      /* Un seul vol fluide : recule d'autant plus que le prospect est loin, puis descend sur lui (vue régionale, nette) */
      var k = Math.min(z.k || 99, z.exact ? 7 : 5), far = d3.geoDistance(focusP, proj.invert([W / 2, cur.y * H]) || focusP);
      var top = Math.max(cur.k, k), dip = far > .05 ? Math.max(0, Math.log(top / Math.max(.6, 1.6 - far))) : 0;
      go(at(z.lon, z.lat, k, .12), reduce ? 0 : Math.round(1100 + Math.min(far, 2.5) * 420), null, dip);
    },
    pulse: function (lon, lat, color) { if (reduce || lon == null || lat == null) return; pulses.push({ b: [lon, lat], c: color || '#7fe9ff', t0: performance.now() }); if (pulses.length > 6) pulses.shift(); kick(); },
    celebrate: function () { if (reduce) return; halo = { t0: performance.now() }; glowT = performance.now(); kick(); },
    lights: function (a, b, ms) { if (reduce || !ms) { lt = b; ltT = null; } else ltT = { a: a, b: b, ms: ms, t0: performance.now() }; kick(); },
    home: function () { focusP = null; focusRoute = ''; document.body.classList.remove('globe-front'); if (full) return; mode = 'home'; go(HOME(), 1100); },
    intro: function () { if (window.NPMap) NPMap.close(); cur = { r: [-60, -5], k: .3, y: .42 }; dirty = true; mode = 'intro'; go(at(15, 5, .45, .42), 1400, function () { go(HOME(), 1500, function () { mode = 'home'; }); }); }
  };
  kick();
})();
