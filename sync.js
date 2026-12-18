/* Numérika Prospect · compte et synchronisation (lot 2).
 * L'appareil garde tout dans IndexedDB (hors connexion d'abord). Chaque modification locale laisse une entrée
 * dans le magasin « outbox » ; quand internet est là, on envoie ces entrées et on reçoit celles des autres appareils.
 * Règle : la modification la plus récente gagne ; une suppression est douce (le serveur garde la donnée) ;
 * le journal d'appels se fusionne appel par appel, et le statut de chaque fiche est recalculé depuis ce journal.
 * Chargé avant app.js : n'utilise les variables de l'app (db, S, render…) qu'à l'intérieur des fonctions. */
'use strict';
(function () {
  // Adresse de l'API (Worker Cloudflare). Vide = synchronisation pas encore active sur ce site.
  const API = 'https://numerika-prospect-api.justicedodji.workers.dev';
  const LOCAL_API = 'http://localhost:8787';
  const api = () => (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? LOCAL_API : API);

  const KIND = { prospects: 'p', calls: 'c', meta: 'm' };
  const STORE = { p: 'prospects', c: 'calls', m: 'meta' };
  const SYNC_META = ['domains', 'seq', 'userName', 'bossPhone', 'dailyGoal'];
  const LS = 'np-session';

  const st = { session: null, busy: false, lastOk: null, lastErr: '', pending: 0, timer: null, needsChoice: null };
  try { st.session = JSON.parse(localStorage.getItem(LS) || 'null'); } catch (e) {}
  try { st.lastOk = +localStorage.getItem('np-sync-ok') || null; } catch (e) {}
  const sheetOpen = () => { const s = document.getElementById('sheet'); return s && !s.classList.contains('hidden'); };
  const closeIfOpen = () => { if (sheetOpen()) closeSheet(); };
  const saveSession = s => { st.session = s; try { s ? localStorage.setItem(LS, JSON.stringify(s)) : localStorage.removeItem(LS); } catch (e) {} };

  /* ---------- Suivi des modifications (appelé par les écritures de l'app) ---------- */
  function tracked(store, key) { return store === 'prospects' || store === 'calls' || (store === 'meta' && SYNC_META.includes(key)); }
  // Horloge qui ne recule jamais (deux écritures dans la même milliseconde restent ordonnées).
  let lastU = 0; const tick = () => (lastU = Math.max(Date.now(), lastU + 1));
  function entry(store, key, deleted) { return { k: KIND[store] + ':' + key, kind: KIND[store], id: key, u: tick(), deleted: !!deleted }; }

  /* ---------- Réseau ---------- */
  async function call(path, body, method = 'POST') {
    const base = api(); if (!base) throw Object.assign(new Error('Synchronisation pas encore active'), { code: 'off' });
    const h = { 'Content-Type': 'application/json' };
    if (st.session && st.session.token) h.Authorization = 'Bearer ' + st.session.token;
    let res;
    try { res = await fetch(base + path, { method, headers: h, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }); }
    catch (e) { throw Object.assign(new Error('Pas de connexion au serveur'), { code: 'net' }); }
    let j = {}; try { j = await res.json(); } catch (e) {}
    if (!res.ok) {
      if (res.status === 401 && path !== '/api/login') { saveSession(null); }
      throw Object.assign(new Error(j.message || 'Erreur ' + res.status), { code: j.error || res.status, status: res.status });
    }
    return j;
  }
  const device = () => (navigator.userAgentData && navigator.userAgentData.platform) || (/Android/.test(navigator.userAgent) ? 'Android' : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : 'Ordinateur');

  /* ---------- IndexedDB (magasins de l'app) ---------- */
  function idb(stores, mode, fn) {
    return new Promise((res, rej) => {
      const t = db.transaction(stores, mode); let out;
      try { out = fn(t); } catch (e) { rej(e); return; }
      t.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
      t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  }
  const getAllOf = s => idb([s], 'readonly', t => t.objectStore(s).getAll());
  const metaGet = k => idb(['meta'], 'readonly', t => t.objectStore('meta').get(k)).then(r => r ? r.value : undefined);
  const metaSetQuiet = (k, v) => idb(['meta'], 'readwrite', t => t.objectStore('meta').put({ key: k, value: v }));
  async function countPending() { st.pending = await idb(['outbox'], 'readonly', t => t.objectStore('outbox').count()); return st.pending; }

  // Met tout le contenu actuel de l'appareil dans la file d'envoi (première connexion).
  async function enqueueAll() {
    await idb(['prospects', 'calls', 'meta', 'outbox'], 'readwrite', t => {
      const ob = t.objectStore('outbox'); ob.clear();
      t.objectStore('prospects').getAll().onsuccess = e => e.target.result.forEach(p => ob.put(entry('prospects', p.id)));
      t.objectStore('calls').getAll().onsuccess = e => e.target.result.forEach(c => ob.put(entry('calls', c.id)));
      t.objectStore('meta').getAll().onsuccess = e => e.target.result.forEach(m => { if (SYNC_META.includes(m.key)) ob.put(entry('meta', m.key)); });
    });
  }

  /* ---------- Synchronisation ---------- */
  async function syncNow(manual) {
    if (st.busy || !st.session || !api()) return;
    if (!navigator.onLine) { st.lastErr = 'Hors connexion : envoi dès le retour d\'internet'; refreshUi(); return; }
    const linked = await metaGet('syncUser');
    if (linked !== st.session.user.id) { if (manual || !st.needsChoice) await firstLink(); return; }
    st.busy = true; st.lastErr = ''; refreshUi();
    try {
      let since = (await metaGet('syncCursor')) || 0, guard = 0;
      const touched = new Set(); let gotMeta = false, gotAny = false;
      for (;;) {
        // 1) Ce qui part : jusqu'à 300 entrées de la file, avec la donnée actuelle de chaque fiche.
        const out = await idb(['outbox', 'prospects', 'calls', 'meta'], 'readonly', t => {
          const list = []; const req = t.objectStore('outbox').openCursor();
          req.onsuccess = e => {
            const cur = e.target.result; if (!cur || list.length >= 300) return;
            const o = cur.value; const item = { o };
            if (!o.deleted) t.objectStore(STORE[o.kind]).get(o.id).onsuccess = ev => { item.v = ev.target.result; };
            list.push(item); cur.continue();
          };
          return { get result() { return list; } };
        });
        const changes = out.map(({ o, v }) => {
          if (o.deleted || !v) return { kind: o.kind, id: o.id, u: o.u, deleted: true };
          return { kind: o.kind, id: o.id, u: o.u, data: o.kind === 'm' ? { value: v.value } : v };
        });
        const r = await call('/api/sync', { since, changes });
        // 2) Retirer de la file ce qui est parti (sauf si la fiche a encore changé entre-temps).
        if (out.length) await idb(['outbox'], 'readwrite', t => {
          const ob = t.objectStore('outbox');
          out.forEach(({ o }) => { ob.get(o.k).onsuccess = e => { const cur = e.target.result; if (cur && cur.u === o.u) ob.delete(o.k); }; });
        });
        // 3) Ce qui arrive des autres appareils.
        if (r.rows.length) { gotAny = true; const m = await applyRows(r.rows, touched); gotMeta = gotMeta || m; }
        since = r.cursor; await metaSetQuiet('syncCursor', since);
        const left = await countPending();
        if ((!r.more && !left) || ++guard > 60) break;
      }
      if (gotAny) { await afterPull(touched, gotMeta); }
      st.lastOk = Date.now(); try { localStorage.setItem('np-sync-ok', String(st.lastOk)); } catch (e) {}
      if (manual) toast('Synchronisé ✓');
    } catch (e) {
      st.lastErr = e.code === 'net' ? 'Serveur injoignable, nouvel essai plus tard' : e.message;
      if (e.status === 401) { st.lastErr = 'Session expirée : reconnecte-toi'; }
      if (manual) toast(st.lastErr);
    } finally { st.busy = false; await countPending(); refreshUi(); }
  }

  // Applique les lignes reçues, sauf quand l'appareil a une modification plus récente pas encore envoyée.
  async function applyRows(rows, touched) {
    let meta = false;
    await idb(['outbox', 'prospects', 'calls', 'meta'], 'readwrite', t => {
      const ob = t.objectStore('outbox');
      rows.forEach(r => {
        const k = r.kind + ':' + r.id, store = t.objectStore(STORE[r.kind]);
        ob.get(k).onsuccess = e => {
          const mine = e.target.result;
          if (r.kind === 'm' && !r.deleted && r.data) {
            // Réglages : domaines réunis, compteur de fiches au plus haut ; sinon le plus récent.
            store.get(r.id).onsuccess = ev => {
              const loc = ev.target.result ? ev.target.result.value : undefined; let val = r.data.value;
              if (r.id === 'domains' && Array.isArray(loc)) { val = [...new Set([...(val || []), ...loc])]; if (val.length !== (r.data.value || []).length) ob.put(entry('meta', 'domains')); }
              else if (r.id === 'seq') { val = Math.max(+val || 0, +loc || 0); if (val !== r.data.value) ob.put(entry('meta', 'seq')); }
              else if (mine && mine.u > r.u) return;
              store.put({ key: r.id, value: val }); if (mine && r.id !== 'domains' && r.id !== 'seq') ob.delete(k);
            };
            meta = true; return;
          }
          if (mine && mine.u > r.u) return;           // la version de l'appareil est plus récente : elle partira
          if (mine) ob.delete(k);
          if (r.kind === 'c' && r.deleted) store.get(r.id).onsuccess = ev => { if (ev.target.result) touched.add(ev.target.result.prospectId); store.delete(r.id); };
          else if (r.deleted) store.delete(r.id); else if (r.data) store.put(r.data);
          if (r.kind === 'c' && r.data) touched.add(r.data.prospectId);
          if (r.kind === 'p') touched.add(r.id);
        };
      });
    });
    return meta;
  }

  async function afterPull(touched, gotMeta) {
    await loadAll();
    // Le journal fusionné fait foi : statut, rappel et dernier appel de chaque fiche touchée sont recalculés.
    for (const id of touched) { const p = id && byId(id); if (p) await recomputeQuiet(p); }
    await fixNumbers();
    if (gotMeta && window.NPGlobe) globePins();
    render();
  }
  async function recomputeQuiet(p) {
    const d = derive(p), keys = Object.keys(d);
    if (keys.some(k => (p[k] ?? null) !== (d[k] ?? null))) { Object.assign(p, d, { updatedAt: localISO(new Date()) }); await put('prospects', p); }
  }
  // Deux appareils hors ligne peuvent donner le même n° à deux fiches : la plus récente change de n°.
  async function fixNumbers() {
    const seen = new Map();
    const list = [...S.prospects].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id));
    for (const p of list) {
      if (!p.num) continue;
      if (seen.has(p.num)) { p.num = await nextNum(); p.updatedAt = localISO(new Date()); await put('prospects', p); }
      else seen.set(p.num, p.id);
    }
  }

  /* ---------- Première connexion de cet appareil ---------- */
  async function firstLink() {
    const local = (await getAllOf('prospects')).length, calls = (await getAllOf('calls')).length;
    let remote;
    try { remote = await call('/api/me', null, 'GET'); } catch (e) { st.lastErr = e.message; refreshUi(); return; }
    const linked = await metaGet('syncUser');
    if (!local && !calls) { await linkTo(false); return; }
    st.needsChoice = { local, calls, remote, other: linked && linked !== st.session.user.id };
    showChoice();
  }
  async function linkTo(sendLocal) {
    st.needsChoice = null;
    if (sendLocal) await enqueueAll(); else await idb(['outbox'], 'readwrite', t => t.objectStore('outbox').clear());
    await metaSetQuiet('syncCursor', 0);
    await metaSetQuiet('syncUser', st.session.user.id);
    closeIfOpen(); await syncNow(false);
  }
  async function replaceLocal() {
    await idb(['prospects', 'calls', 'outbox'], 'readwrite', t => { ['prospects', 'calls', 'outbox'].forEach(s => t.objectStore(s).clear()); });
    await metaSetQuiet('syncCursor', 0); await metaSetQuiet('syncUser', st.session.user.id);
    st.needsChoice = null; await loadAll(); closeIfOpen(); render(); await syncNow(false);
  }
  function showChoice() {
    const c = st.needsChoice; if (!c) return;
    const online = c.remote.prospects + c.remote.calls;
    const here = `<b>${c.local}</b> fiche${c.local > 1 ? 's' : ''} et <b>${c.calls}</b> appel${c.calls > 1 ? 's' : ''}`;
    openSheet(`<div class="sh-title">Première synchronisation de cet appareil</div>
      <div class="sh-sub">${esc(st.session.user.email)}</div>
      ${c.other ? '<div class="note" style="margin-top:10px">Cet appareil était relié à un autre compte.</div>' : ''}
      <div class="note" style="margin-top:12px">Cet appareil contient ${here}.${online ? ` Ton compte en ligne a déjà <b>${c.remote.prospects}</b> fiches et <b>${c.remote.calls}</b> appels.` : ' Ton compte en ligne est vide.'}</div>
      <div class="note" style="margin-top:8px">Une sauvegarde complète de cet appareil est téléchargée d'abord. Rien n'est effacé sur ce téléphone sans ton choix.</div>
      <button class="btn primary block" style="margin-top:14px" data-act="syncsend">${online ? 'Sauvegarder puis réunir les deux' : 'Sauvegarder puis envoyer sur mon compte'}</button>
      ${online ? '<div class="pill-help">Réunir : les fiches des deux côtés sont gardées ; une même liste importée des deux côtés apparaîtra en double.</div><button class="btn block" style="margin-top:8px" data-act="syncreplace">Sauvegarder puis garder seulement le compte en ligne</button>' : ''}
      <button class="btn ghost block" style="margin-top:8px" data-act="synclater">Plus tard</button>`);
  }

  /* ---------- Connexion ---------- */
  let mode = 'login';
  async function openLogin(m) {
    if (!api()) { toast('La synchronisation sera bientôt activée'); return; }
    mode = m || mode;
    let open = null; try { open = (await call('/api/open', null, 'GET')).signupOpen; } catch (e) {}
    if (open === true && !m) mode = 'signup';
    const signup = mode === 'signup';
    openSheet(`<div class="sh-title">${signup ? 'Créer mon compte' : 'Me connecter'}</div>
      <div class="sh-sub">${signup ? 'Le premier compte créé devient le compte administrateur.' : 'Retrouve tes prospects sur tous tes appareils.'}</div>
      <div class="chips" style="margin-top:12px"><button class="chip ${!signup ? 'on' : ''}" data-act="authlogin">Me connecter</button><button class="chip ${signup ? 'on' : ''}" data-act="authsignup">Créer mon compte</button></div>
      <form id="authForm" autocomplete="on">
        <div class="field"><label for="aEmail">E-mail</label><input id="aEmail" type="email" autocomplete="username" inputmode="email" required></div>
        <div class="field"><label for="aPass">Mot de passe${signup ? ' (8 caractères minimum)' : ''}</label><input id="aPass" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" minlength="${signup ? 8 : 1}" required></div>
        ${signup ? '<div class="field"><label for="aPass2">Confirme le mot de passe</label><input id="aPass2" type="password" autocomplete="new-password" required></div>' : ''}
        <div class="note" id="aErr" style="color:#f0a0a8;min-height:18px"></div>
        <button class="btn primary block" type="submit" id="aGo">${signup ? 'Créer mon compte' : 'Me connecter'}</button>
      </form>
      ${signup ? '<div class="pill-help">Note bien ton mot de passe : il n\'y a pas encore de récupération par e-mail.</div>' : ''}
      <button class="btn ghost block" style="margin-top:6px" data-close>Annuler</button>`);
    $('#authForm').onsubmit = async ev => {
      ev.preventDefault();
      const email = $('#aEmail').value.trim(), password = $('#aPass').value;
      if (signup && password !== $('#aPass2').value) { $('#aErr').textContent = 'Les deux mots de passe ne sont pas identiques.'; return; }
      $('#aGo').disabled = true; $('#aErr').textContent = '';
      try {
        const r = await call(signup ? '/api/signup' : '/api/login', { email, password, device: device() });
        saveSession({ token: r.token, user: r.user, expiresAt: r.expiresAt });
        closeSheet(); toast(signup ? 'Compte créé ✓' : 'Connecté ✓'); render();
        await syncNow(true);
      } catch (e) { $('#aErr').textContent = e.message; $('#aGo').disabled = false; }
    };
  }
  async function logout() {
    if (!confirm('Te déconnecter ? Tes données restent sur cet appareil ; ce que tu modifies ensuite partira à ta prochaine connexion.')) return;
    try { await call('/api/logout', {}); } catch (e) {}
    saveSession(null); st.lastErr = ''; render(); toast('Déconnecté');
  }

  /* ---------- Affichage ---------- */
  function ago(t) { if (!t) return 'jamais'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "à l'instant" : m < 60 ? `il y a ${m} min` : m < 1440 ? `il y a ${Math.round(m / 60)} h` : `le ${new Date(t).toLocaleDateString('fr-FR')}`; }
  function homeLine() {
    if (!st.session) return `<button class="h-sync" data-act="authopen"><i></i>Données sur cet appareil · pas encore synchronisées</button>`;
    const cls = st.lastErr ? 'warn' : st.pending ? 'wait' : 'ok';
    const txt = st.busy ? 'Synchronisation…' : st.needsChoice ? 'Première synchronisation à valider' : st.lastErr ? st.lastErr : st.pending ? `${st.pending} modification${st.pending > 1 ? 's' : ''} à envoyer` : `Synchronisé ${ago(st.lastOk)}`;
    return `<button class="h-sync ${cls}" data-act="syncnow"><i></i>${esc(txt)}</button>`;
  }
  function card() {
    if (!api()) return `<h2>Compte et synchronisation</h2><div class="card"><div class="note">La synchronisation entre tes appareils arrive bientôt. En attendant, tout reste sur cet appareil.</div></div>`;
    if (!st.session) return `<h2>Compte et synchronisation</h2>
      <div class="card sec-actions"><div class="note">Connecte-toi pour retrouver tes prospects, tes appels et tes rendez-vous sur ton téléphone et ton ordinateur. Tout continue de marcher sans internet.</div>
      <button class="btn primary block" data-act="authopen">Me connecter ou créer mon compte</button></div>`;
    return `<h2>Compte et synchronisation</h2>
      <div class="card sec-actions">
        <div class="note">Connecté : <b>${esc(st.session.user.email)}</b>${st.session.user.role === 'admin' ? ' · administrateur' : ''}</div>
        <div class="note">Dernière synchronisation : <b>${ago(st.lastOk)}</b>${st.pending ? ` · ${st.pending} modification(s) en attente` : ''}${st.lastErr ? `<br><span style="color:#f0a0a8">${esc(st.lastErr)}</span>` : ''}</div>
        <button class="btn primary block" data-act="syncnow">Synchroniser maintenant</button>
        <button class="btn ghost block" data-act="authlogout">Me déconnecter</button>
      </div>`;
  }
  function refreshUi() {
    const h = document.querySelector('.h-sync'); if (h) h.outerHTML = homeLine();
    const a = document.activeElement;
    if (typeof S !== 'undefined' && S.tab === 'data' && !sheetOpen() && !(a && /INPUT|SELECT|TEXTAREA/.test(a.tagName))) {
      const y = window.scrollY; render(); window.scrollTo(0, y);
    }
  }

  /* ---------- Déclencheurs ---------- */
  let soon = null;
  function schedule() { clearTimeout(soon); soon = setTimeout(() => syncNow(false), 2500); }
  function start() {
    countPending().then(refreshUi);
    if (!st.session) return;
    syncNow(false);
    window.addEventListener('online', () => syncNow(false));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(false); });
    st.timer = setInterval(() => { if (document.visibilityState === 'visible') syncNow(false); }, 60000);
  }
  const actions = {
    authopen: () => openLogin(),
    authlogin: () => openLogin('login'),
    authsignup: () => openLogin('signup'),
    authlogout: logout,
    syncnow: () => st.session ? syncNow(true) : openLogin(),
    async syncsend() { await exportBackup(); await linkTo(true); },
    async syncreplace() {
      if (!confirm('Les fiches de cet appareil seront remplacées par celles du compte en ligne. La sauvegarde va être téléchargée d\'abord. Continuer ?')) return;
      await exportBackup(); await replaceLocal();
    },
    synclater() { st.needsChoice = 'later'; closeSheet(); toast('Synchronisation en pause sur cet appareil'); }
  };

  window.NPSync = {
    tracked, entry, start, schedule, card, homeLine, actions,
    get signedIn() { return !!st.session; },
    _state: st, syncNow
  };
})();
