/* Numérika Prospect — carte détaillée au zoom (MapLibre GL + tuiles OpenStreetMap d'OpenFreeMap, sans clé).
   Chargée seulement quand on zoome fort sur le globe et qu'il y a du réseau. Hors ligne, le globe reste. */
(function () {
  'use strict';
  var STYLE = 'https://tiles.openfreemap.org/styles/dark';
  var DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
  var ATTR = 'Relief <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Terrain Tiles</a>'; /* OpenFreeMap, OpenMapTiles et OpenStreetMap sont crédités par la source des tuiles elle-même */
  var NICHE = ['#7fe9ff', '#b69bff', '#ffb36b', '#8ff5c8', '#ff8fb8', '#ffe27a', '#6fb8ff', '#c6ff8f'];
  var CLOSE_Z = 2, closeZ = CLOSE_Z;
  var map = null, box = null, state = 'idle', until = 0, pulseRaf = 0, lastPulse = 0, ver = '';
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  try { ver = (document.querySelector('script[src*="map.js"]').src.match(/\?v=(\d+)/) || [])[1] || ''; } catch (e) {}

  function lib() {
    if (window.maplibregl) return Promise.resolve();
    return new Promise(function (ok, ko) {
      var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'vendor/maplibre/maplibre-gl.css?v=' + ver; document.head.appendChild(l);
      var s = document.createElement('script'); s.src = 'vendor/maplibre/maplibre-gl.js?v=' + ver; s.onload = function () { window.maplibregl ? ok() : ko(); }; s.onerror = ko; document.head.appendChild(s);
    });
  }
  function hash(s) { var h = 0; s = String(s || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }
  /* Repères approximatifs (centre de ville) écartés de quelques centaines de mètres pour ne pas s'empiler */
  function spot(p) {
    if (p.exact) return [p.lon, p.lat];
    var h = hash(p.label), a = (h % 360) * Math.PI / 180, r = .004 + (h % 97) / 97 * .011;
    return [p.lon + Math.cos(a) * r / Math.max(.3, Math.cos(p.lat * Math.PI / 180)), p.lat + Math.sin(a) * r];
  }
  function data() {
    var pins = window.NPGlobe && NPGlobe.getPins ? NPGlobe.getPins() : [];
    var pts = pins.map(function (p) { return { id: p.label, name: p.name || '', color: p.color || '#7fe9ff', dom: p.domain || '', c: spot(p) }; });
    /* Liens d'une même niche : chaque prospect relié à son plus proche voisin du même domaine */
    var by = {}, lines = [], seen = {};
    pts.forEach(function (p) { if (p.dom) (by[p.dom] = by[p.dom] || []).push(p); });
    Object.keys(by).forEach(function (d) {
      var g = by[d], col = NICHE[hash(d) % NICHE.length];
      if (g.length > 400) g = g.slice(0, 400);
      g.forEach(function (a) {
        var best = null, bd = 1e9;
        g.forEach(function (b) { if (b === a) return; var dx = (a.c[0] - b.c[0]) * Math.cos(a.c[1] * Math.PI / 180), dy = a.c[1] - b.c[1], dd = dx * dx + dy * dy; if (dd < bd) { bd = dd; best = b; } });
        if (!best) return; var key = a.id < best.id ? a.id + '|' + best.id : best.id + '|' + a.id; if (seen[key]) return; seen[key] = 1;
        lines.push({ type: 'Feature', properties: { color: col }, geometry: { type: 'LineString', coordinates: [a.c, best.c] } });
      });
    });
    return {
      pts: { type: 'FeatureCollection', features: pts.map(function (p) { return { type: 'Feature', properties: { id: p.id, name: p.name, color: p.color }, geometry: { type: 'Point', coordinates: p.c } }; }) },
      lines: { type: 'FeatureCollection', features: lines }
    };
  }
  function paint(id, k, v) { try { map.setPaintProperty(id, k, v); } catch (e) {} }
  function layout(id, k, v) { try { map.setLayoutProperty(id, k, v); } catch (e) {} }
  /* Habillage sombre assorti à l'application : bleu nuit, routes fines, noms lisibles */
  function restyle() {
    var en = document.documentElement.lang === 'en';
    /* Vue globe façon Google Maps : la Terre ronde de loin, la carte à plat en approchant */
    try { map.setProjection({ type: 'globe' }); } catch (e) {}
    try { map.setSky({ 'sky-color': '#0a1f3d', 'horizon-color': '#1d4f7a', 'fog-color': '#07162b', 'sky-horizon-blend': .6, 'horizon-fog-blend': .5, 'fog-ground-blend': .9, 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 6, .6, 9, 0] }); } catch (e) {}
    var name = ['coalesce', ['get', en ? 'name:en' : 'name:fr'], ['get', 'name:latin'], ['get', 'name']];
    map.getStyle().layers.forEach(function (l) {
      var id = l.id, t = l.type;
      if (t === 'background') paint(id, 'background-color', '#040b18');
      else if (id === 'water') paint(id, 'fill-color', '#061a33');
      else if (t === 'fill' && /landcover|park|wood/.test(id)) { paint(id, 'fill-color', '#0a2230'); paint(id, 'fill-opacity', .45); }
      else if (t === 'fill' && /residential|landuse/.test(id)) { paint(id, 'fill-color', '#0b1b30'); paint(id, 'fill-opacity', .6); }
      else if (id === 'building') layout(id, 'visibility', 'none');
      else if (t === 'line' && id === 'waterway') paint(id, 'line-color', '#0b2d52');
      else if (t === 'line' && /motorway/.test(id)) paint(id, 'line-color', /casing/.test(id) ? '#081428' : '#5b9fd0');
      else if (t === 'line' && /major/.test(id)) paint(id, 'line-color', /casing/.test(id) ? '#081428' : '#3f7eae');
      else if (t === 'line' && /minor/.test(id)) paint(id, 'line-color', '#2a557d');
      else if (t === 'line' && /path|pier/.test(id)) paint(id, 'line-color', '#1b3b5c');
      else if (t === 'line' && /rail/.test(id)) paint(id, 'line-color', '#1a3352');
      else if (t === 'line' && /boundary_country/.test(id)) paint(id, 'line-color', '#4c86b5');
      else if (t === 'line' && /boundary/.test(id)) paint(id, 'line-color', '#25476a');
      else if (t === 'symbol') {
        if (/oneway/.test(id)) { layout(id, 'visibility', 'none'); return; }
        if (/^place|water_name|highway_name/.test(id)) layout(id, 'text-field', name);
        paint(id, 'text-halo-color', '#040b18'); paint(id, 'text-halo-width', 1.4);
        paint(id, 'text-color', /city_large|country/.test(id) ? '#e4f6ff' : /city|town/.test(id) ? '#bfe6fb' : /suburb|village|other/.test(id) ? '#8fc4e6' : /water/.test(id) ? '#4f86b3' : '#7fa6c6');
      }
    });
    /* Relief réel : ombrage et terrain en volume (données d'altitude libres, sans clé) */
    try {
      map.addSource('dem', { type: 'raster-dem', tiles: [DEM], tileSize: 256, maxzoom: 14, encoding: 'terrarium' });
      map.addSource('dem-t', { type: 'raster-dem', tiles: [DEM], tileSize: 256, maxzoom: 14, encoding: 'terrarium' });
      map.addLayer({ id: 'np-relief', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': .6, 'hillshade-shadow-color': '#00040c', 'hillshade-highlight-color': '#3c79a8', 'hillshade-accent-color': '#0b2140', 'hillshade-illumination-direction': 315 } }, 'building');
      map.setTerrain({ source: 'dem-t', exaggeration: 1.4 });
    } catch (e) {}
    /* Ville de nuit en 3D : bâtiments anthracite, hauteur réelle d'OpenStreetMap quand elle existe */
    try {
      try { map.setLight({ anchor: 'map', color: '#d6e6ff', intensity: .42, position: [1.4, 205, 38] }); } catch (e) {}
      var hgt = ['coalesce', ['get', 'render_height'], 6], base = ['coalesce', ['get', 'render_min_height'], 0];
      map.addLayer({ id: 'np-bati', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building', minzoom: 14,
        paint: { 'fill-extrusion-color': ['interpolate', ['linear'], hgt, 0, '#1b2333', 15, '#232d40', 40, '#2c384e', 120, '#3a4862'],
          'fill-extrusion-opacity': .96, 'fill-extrusion-vertical-gradient': true,
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.2, hgt], 'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.2, base] } }, 'highway_name_other');
    } catch (e) {}
    /* Vrais lieux d'OpenStreetMap : hôtels, écoles, banques, restaurants… (nom + petit repère) */
    try {
      var poiName = ['coalesce', ['get', en ? 'name:en' : 'name:fr'], ['get', 'name:latin'], ['get', 'name']];
      var poiCol = ['match', ['get', 'class'], ['lodging'], '#b79cff', ['restaurant', 'fast_food', 'cafe', 'bar', 'beer', 'ice_cream'], '#f2b45a', ['shop', 'grocery', 'clothing_store', 'jewelry', 'bakery', 'alcohol_shop', 'hardware', 'furniture'], '#ef8fb5', ['school', 'college', 'library', 'kindergarten'], '#7fd3a8', ['hospital', 'pharmacy', 'dentist', 'doctors'], '#ff8b8b', ['bank', 'atm', 'post', 'town_hall', 'police'], '#7fc4ff', ['place_of_worship'], '#d9c48a', '#8fa9c4'];
      var rankF = ['<=', ['coalesce', ['get', 'rank'], 99], ['step', ['zoom'], 6, 15, 14, 16, 30, 17, 99]];
      map.addLayer({ id: 'np-poi-dot', type: 'circle', source: 'openmaptiles', 'source-layer': 'poi', minzoom: 14, filter: ['all', ['has', 'name'], rankF],
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 2.2, 18, 4.5], 'circle-color': poiCol, 'circle-opacity': .9, 'circle-stroke-color': '#040b18', 'circle-stroke-width': 1 } });
      map.addLayer({ id: 'np-poi-name', type: 'symbol', source: 'openmaptiles', 'source-layer': 'poi', minzoom: 15, filter: ['all', ['has', 'name'], rankF],
        layout: { 'text-field': poiName, 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 15, 10.5, 18, 12.5], 'text-offset': [0, .9], 'text-anchor': 'top', 'text-max-width': 8, 'text-optional': true },
        paint: { 'text-color': poiCol, 'text-halo-color': '#040b18', 'text-halo-width': 1.4 } });
    } catch (e) {}
    /* Les prospects : points lumineux et raccords d'une même niche */
    var d = data();
    map.addSource('np-links', { type: 'geojson', data: d.lines });
    map.addSource('np', { type: 'geojson', data: d.pts });
    map.addLayer({ id: 'np-links-glow', type: 'line', source: 'np-links', layout: { 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 5, 'line-blur': 4, 'line-opacity': .22 } });
    map.addLayer({ id: 'np-links', type: 'line', source: 'np-links', layout: { 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, .6, 14, 1.6], 'line-opacity': .75 } });
    map.addLayer({ id: 'np-halo', type: 'circle', source: 'np', paint: { 'circle-color': ['get', 'color'], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 9, 12, 20, 16, 30], 'circle-blur': 1, 'circle-opacity': .35 } });
    map.addLayer({ id: 'np-core', type: 'circle', source: 'np', paint: { 'circle-color': ['get', 'color'], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 14, 7], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.4, 'circle-stroke-opacity': .85 } });
    map.addLayer({ id: 'np-name', type: 'symbol', source: 'np', minzoom: 11, layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 13, 'text-offset': [0, 1.35], 'text-anchor': 'top', 'text-max-width': 9 }, paint: { 'text-color': '#eafaff', 'text-halo-color': '#040b18', 'text-halo-width': 1.6 } });
    addTraffic();
    map.on('click', 'np-core', function (e) { var f = e.features && e.features[0]; if (f && window.NPGlobe && NPGlobe.pick) NPGlobe.pick(f.properties.id); });
    map.on('mouseenter', 'np-core', function () { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'np-core', function () { map.getCanvas().style.cursor = ''; });
  }
  /* Trafic réel (TomTom, via le serveur) : lignes de couleur sous les noms, interrupteur sur la carte */
  var trafficOn = (function () { try { return localStorage.getItem('np-traffic') !== '0'; } catch (e) { return true; } })();
  function addTraffic() {
    var t = window.NPSync && NPSync.traffic; if (!t) return;
    try {
      map.addSource('np-traffic', { type: 'raster', tiles: [t.base + '/api/traffic/{z}/{x}/{y}.png'], tileSize: 256, minzoom: 6, maxzoom: 20 });
      map.addLayer({ id: 'np-traffic', type: 'raster', source: 'np-traffic', minzoom: 9, layout: { visibility: trafficOn ? 'visible' : 'none' }, paint: { 'raster-opacity': .85, 'raster-fade-duration': 250 } }, 'highway_name_other');
    } catch (e) { return; }
    var b = document.createElement('button'); b.type = 'button'; b.className = 'npmap-traffic' + (trafficOn ? ' on' : ''); b.textContent = 'Trafic';
    b.setAttribute('aria-pressed', String(trafficOn));
    b.addEventListener('click', function () {
      trafficOn = !trafficOn; try { localStorage.setItem('np-traffic', trafficOn ? '1' : '0'); } catch (e) {}
      layout('np-traffic', 'visibility', trafficOn ? 'visible' : 'none'); b.classList.toggle('on', trafficOn); b.setAttribute('aria-pressed', String(trafficOn));
    });
    if (box) box.appendChild(b);
  }
  /* Respiration lente des points (15 images/s, seulement quand la carte est visible) */
  function pulse(now) {
    pulseRaf = 0; if (state !== 'open' || document.hidden || reduce) return;
    if (now - lastPulse > 66) { lastPulse = now; var s = .5 + .5 * Math.sin(now / 520); paint('np-halo', 'circle-opacity', .18 + s * .32); }
    pulseRaf = requestAnimationFrame(pulse);
  }
  function fail() {
    if (map) { try { map.remove(); } catch (e) {} map = null; }
    if (box) { box.remove(); box = null; }
    document.body.classList.remove('map-on');
    state = 'idle'; until = Date.now() + 30000;
    if (window.NPGlobe && NPGlobe.pause) NPGlobe.pause(false);
  }
  function close() {
    if (state !== 'open' && state !== 'loading') return;
    if (state === 'loading') return fail();
    state = 'closing';
    var c = map.getCenter(), z = map.getZoom();
    if (window.NPGlobe && NPGlobe.fromMap) NPGlobe.fromMap({ lon: c.lng, lat: c.lat, zoom: z });
    box.classList.remove('on'); document.body.classList.remove('map-on');
    var m = map, b = box; map = null; box = null;
    setTimeout(function () { try { m.remove(); } catch (e) {} b.remove(); state = 'idle'; until = Date.now() + 1500; }, 650);
  }
  function open(v) {
    if (state !== 'idle' || Date.now() < until) return false;
    if (navigator.onLine === false) { until = Date.now() + 10000; return false; }
    state = 'loading';
    box = document.createElement('div'); box.id = 'npmap';
    box.innerHTML = '<div class="npmap-c"></div><button class="npmap-back" type="button" aria-label="Globe"><svg viewBox="0 0 24 24" class="ic"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3z"/></svg></button>';
    document.body.appendChild(box);
    box.querySelector('.npmap-back').addEventListener('click', close);
    var guard = setTimeout(function () { if (state === 'loading') fail(); }, 15000);
    lib().then(function () {
      if (state !== 'loading') return;
      maplibregl.setMaxParallelImageRequests && maplibregl.setMaxParallelImageRequests(12);
      map = new maplibregl.Map({
        container: box.querySelector('.npmap-c'), style: STYLE, center: [v.lon, v.lat], zoom: v.zoom, pitch: 0, bearing: 0,
        attributionControl: false, maxPitch: 72, minZoom: .5, fadeDuration: 150, pixelRatio: Math.min(2, window.devicePixelRatio || 1),
        antialias: false, renderWorldCopies: false, dragRotate: true, pitchWithRotate: true,
        transformRequest: function (url) { var t = window.NPSync && NPSync.traffic; return t && url.indexOf(t.base + '/api/traffic/') === 0 ? { url: url, headers: { Authorization: 'Bearer ' + t.token } } : { url: url }; }
      });
      /* Même place que le globe à l'écran (il est souvent dans le haut de l'accueil), puis glisse au centre */
      var padB = v.y != null ? Math.max(0, Math.round(innerHeight * (1 - 2 * v.y))) : 0;
      if (padB && !v.bounds) try { map.setPadding({ top: 0, bottom: padB, left: 0, right: 0 }); } catch (e) {}
      /* Pays touché : la carte cadre tout le pays */
      if (v.bounds) { try { var bb = v.bounds, w = bb[0][0], e2 = bb[1][0]; if (e2 < w) e2 += 360; map.fitBounds([[w, Math.max(-84, bb[0][1])], [e2, Math.min(84, bb[1][1])]], { padding: 40, duration: 0, maxZoom: 9 }); } catch (e) {} }
      map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: ATTR }), 'bottom-left');
      /* Boussole : un appui remet le nord en haut et la vue à plat */
      try { map.addControl(new maplibregl.NavigationControl({ showZoom: false, visualizePitch: true }), 'top-right'); } catch (e) {}
      map.on('error', function (e) { if (e && e.sourceId) return; if (state === 'loading') { clearTimeout(guard); fail(); } });
      map.on('style.load', function () { try { restyle(); } catch (e) {} });
      var shown = false;
      function show() {
        if (shown || state !== 'loading') return; shown = true; clearTimeout(guard);
        state = 'open'; box.classList.add('on'); document.body.classList.add('map-on');
        closeZ = Math.max(.9, Math.min(CLOSE_Z, map.getZoom() - 1.4));
        if (window.NPGlobe && NPGlobe.pause) setTimeout(function () { if (state === 'open') NPGlobe.pause(true); }, 700);
        if (!reduce && v.bounds) map.easeTo({ pitch: 25, duration: 1200 });
        else if (padB) map.easeTo({ padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: reduce ? 0 : 1200 });
        if (!pulseRaf) pulseRaf = requestAnimationFrame(pulse);
      }
      map.once('load', function () { map.once('idle', show); setTimeout(show, 2500); });
      /* En approchant d'une rue, la vue s'incline une fois pour montrer la ville en volume (comme Google Maps) */
      var tilted = false;
      map.on('zoomend', function () {
        if (state !== 'open') return;
        var z = map.getZoom();
        if (z < closeZ) return close();
        if (!tilted && !reduce && z >= 15 && map.getPitch() < 15) { tilted = true; map.easeTo({ pitch: 55, duration: 900 }); }
      });
    }).catch(function () { clearTimeout(guard); fail(); });
    return true;
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && state === 'open' && !pulseRaf) pulseRaf = requestAnimationFrame(pulse); });
  addEventListener('offline', function () { if (state === 'loading') fail(); });
  var warmed = false;
  function warm() { if (warmed || navigator.onLine === false || window.maplibregl) return; warmed = true; try { fetch('vendor/maplibre/maplibre-gl.js?v=' + ver).catch(function () {}); fetch(STYLE, { mode: 'cors' }).catch(function () {}); } catch (e) {} }
  window.NPMap = {
    warm: warm,
    open: open, close: close,
    isOpen: function () { return state === 'open' || state === 'loading'; },
    flyTo: function (lon, lat, zoom) { if (map && state === 'open') map.flyTo({ center: [lon, lat], zoom: zoom || 16, pitch: 55, duration: reduce ? 0 : 1600 }); },
    refresh: function () { if (!map || state !== 'open') return; try { var d = data(); map.getSource('np').setData(d.pts); map.getSource('np-links').setData(d.lines); } catch (e) {} }
  };
})();
