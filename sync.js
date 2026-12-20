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
  const SYNC_META = ['domains', 'seq', 'userName', 'bossPhone', 'dailyGoal', 'goalHist', 'catalog', 'waTpl'];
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
      if (res.status === 401 && j.error === 'unauthorized') { saveSession(null); st.me = null; }
      throw Object.assign(new Error(j.message || 'Erreur ' + res.status), { code: j.error || res.status, status: res.status });
    }
    return j;
  }
  // Identifiant aléatoire de cet appareil (aucune donnée personnelle) : évite le code e-mail sur un appareil déjà connu.
  const devId = () => { try { let d = localStorage.getItem('np-dev'); if (!d || !/^[A-Za-z0-9_-]{16,64}$/.test(d)) { const b = crypto.getRandomValues(new Uint8Array(18)); d = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); localStorage.setItem('np-dev', d); } return d; } catch (e) { return undefined; } };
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
        const r = await call('/api/sync', { since, changes, devId: devId(), owner: linked });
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
      if (e.code === 'owner') { st.busy = false; await wipeLocal(st.pending > 0); await linkTo(false); return; }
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

  /* ---------- Chaque compte est étanche ---------- */
  // Vide l'appareil (fiches, appels, réglages du compte). Si des modifications n'ont pas pu partir, une sauvegarde est téléchargée d'abord.
  async function wipeLocal(backup) {
    if (backup) { try { await exportBackup(); } catch (e) {} }
    await idb(['prospects', 'calls', 'outbox', 'meta'], 'readwrite', t => { ['prospects', 'calls', 'outbox', 'meta'].forEach(s => t.objectStore(s).clear()); });
    try { ['np-view', 'np-call'].forEach(k => localStorage.removeItem(k)); } catch (e) {}
    st.pending = 0; st.needsChoice = null;
    await loadAll(); S.openId = null;
  }
  // À la connexion : les données d'un autre compte ne restent jamais sur l'appareil.
  async function guardOwner() {
    const linked = await metaGet('syncUser');
    if (linked && linked !== st.session.user.id) await wipeLocal((await countPending()) > 0);
  }

  /* ---------- Première connexion de cet appareil ---------- */
  async function firstLink() {
    const local = (await getAllOf('prospects')).length, calls = (await getAllOf('calls')).length;
    const linked = await metaGet('syncUser');
    if (!local && !calls) { await linkTo(false); return; }
    if (linked && linked !== st.session.user.id) { await wipeLocal((await countPending()) > 0); await linkTo(false); return; }
    // Données d'avant les comptes : seul l'administrateur peut les verser sur son compte.
    if (st.session.user.role !== 'admin') { await wipeLocal(true); await linkTo(false); return; }
    let remote;
    try { remote = await call('/api/me', null, 'GET'); } catch (e) { st.lastErr = e.message; refreshUi(); return; }
    st.needsChoice = { local, calls, remote, other: linked && linked !== st.session.user.id };
    showChoice();
  }
  async function linkTo(sendLocal) {
    st.needsChoice = null;
    if (sendLocal) await enqueueAll(); else await idb(['outbox'], 'readwrite', t => t.objectStore('outbox').clear());
    await metaSetQuiet('syncCursor', 0);
    await metaSetQuiet('syncUser', st.session.user.id);
    closeIfOpen(); await syncNow(false); afterChoice();
  }
  function afterChoice() { const v = st.pendingVerify; st.pendingVerify = null; if (v) askVerify(v[0], v[1]); }
  async function replaceLocal() {
    await idb(['prospects', 'calls', 'outbox'], 'readwrite', t => { ['prospects', 'calls', 'outbox'].forEach(s => t.objectStore(s).clear()); });
    await metaSetQuiet('syncCursor', 0); await metaSetQuiet('syncUser', st.session.user.id);
    st.needsChoice = null; await loadAll(); closeIfOpen(); render(); await syncNow(false); afterChoice();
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

  /* ---------- Connexion, codes par e-mail, mot de passe ---------- */
  const IC = n => (window.NPPrefs ? NPPrefs.icon(n) : '');
  const passField = (id, label, ac, extra = '') => `<div class="field"><label for="${id}">${label}</label>
    <div class="pass-wrap"><input id="${id}" type="password" autocomplete="${ac}" autocapitalize="off" spellcheck="false" ${extra} required>
    <button type="button" class="pass-eye" data-eye="${id}" aria-label="Afficher le mot de passe">${IC('eye')}</button></div></div>`;
  const codeField = () => `<div class="field"><label for="aCode">Code reçu par e-mail (6 chiffres)</label>
    <input id="aCode" class="code-in" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" placeholder="••••••" required></div>`;
  const errLine = () => '<div class="note err-line" id="aErr"></div>';
  async function openInfo() { try { const o = await call('/api/open', null, 'GET'); st.mailOn = !!o.mail; return o; } catch (e) { return null; } }
  function bindEyes() {
    document.querySelectorAll('[data-eye]').forEach(b => b.onclick = () => {
      const i = document.getElementById(b.dataset.eye), show = i.type === 'password';
      i.type = show ? 'text' : 'password'; b.innerHTML = IC(show ? 'eyeoff' : 'eye');
      b.setAttribute('aria-label', show ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
    });
  }
  function onSubmit(fn) {
    $('#authForm').onsubmit = async ev => {
      ev.preventDefault(); const go = $('#aGo'); go.disabled = true; $('#aErr').textContent = '';
      try { await fn(); } catch (e) { const el = $('#aErr'); if (el) el.textContent = e.message + (e.left ? ` (${e.left} essai${e.left > 1 ? 's' : ''} restant${e.left > 1 ? 's' : ''})` : ''); }
      finally { const g = $('#aGo'); if (g) g.disabled = false; }
    };
    bindEyes(); const f = $('#authForm input'); if (f && !('ontouchstart' in window)) f.focus();
  }
  async function signedIn(r, msg) {
    saveSession({ token: r.token, user: r.user, expiresAt: r.expiresAt });
    await guardOwner();
    closeIfOpen(); toast(msg); bindTriggers(); render(); await syncNow(true);
  }

  let mode = 'login';
  async function openLogin(m) {
    if (!api()) { toast('La synchronisation sera bientôt activée'); return; }
    mode = m || mode;
    const o = await openInfo();
    if (o && o.signupOpen && !m) mode = 'signup';
    const signup = mode === 'signup';
    openSheet(`<div class="sh-title">${signup ? 'Créer mon compte' : 'Me connecter'}</div>
      ${o && o.signupOpen ? `<div class="chips" style="margin-top:12px"><button class="chip ${!signup ? 'on' : ''}" data-act="authlogin">Me connecter</button><button class="chip ${signup ? 'on' : ''}" data-act="authsignup">Créer mon compte</button></div>` : ''}
      <form id="authForm" autocomplete="on">
        <div class="field"><label for="aEmail">E-mail</label><input id="aEmail" type="email" autocomplete="username" inputmode="email" autocapitalize="off" spellcheck="false" required></div>
        ${passField('aPass', 'Mot de passe' + (signup ? ' (8 caractères minimum)' : ''), signup ? 'new-password' : 'current-password', signup ? 'minlength="8"' : '')}
        ${signup ? passField('aPass2', 'Confirme le mot de passe', 'new-password') : ''}
        ${errLine()}
        <button class="btn primary block" type="submit" id="aGo">${signup ? 'Créer mon compte' : 'Me connecter'}</button>
      </form>
      ${!signup ? '<button class="btn ghost block link-btn" data-act="authforgot">Mot de passe oublié ?</button>' : ''}
      <button class="btn ghost block" data-close>Annuler</button>`);
    onSubmit(async () => {
      const email = $('#aEmail').value.trim(), password = $('#aPass').value;
      if (signup && password !== $('#aPass2').value) throw new Error('Les deux mots de passe ne sont pas identiques.');
      const r = await call(signup ? '/api/signup' : '/api/login', { email, password, device: device(), devId: devId() });
      if (r.needCode) return askLoginCode(r, email);
      await signedIn(r, signup ? 'Compte créé ✓' : 'Connecté ✓');
      if (signup && r.verifyTicket) { if (st.needsChoice && st.needsChoice !== 'later') st.pendingVerify = [r.verifyTicket, email]; else askVerify(r.verifyTicket, email); }
    });
  }
  // Connexion sur un nouvel appareil : code envoyé par e-mail.
  function askLoginCode(r, email) {
    let ticket = r.ticket;
    openSheet(`<div class="sh-title">Vérifie que c'est bien toi</div>
      <div class="sh-sub">Un code à 6 chiffres vient d'être envoyé à <b>${esc(r.sentTo || email)}</b>. Regarde aussi dans les spams.</div>
      <form id="authForm">${codeField()}${errLine()}<button class="btn primary block" type="submit" id="aGo">Valider</button></form>
      <button class="btn ghost block" data-act="authopen">Revenir</button>`);
    onSubmit(async () => { const x = await call('/api/login/code', { ticket, code: $('#aCode').value, device: device(), devId: devId() }); await signedIn(x, 'Connecté ✓'); });
  }
  function askVerify(ticket, email) {
    openSheet(`<div class="sh-title">Confirme ton adresse e-mail</div>
      <div class="sh-sub">Code envoyé à <b>${esc(email)}</b>. Une adresse confirmée permet de récupérer ton mot de passe et de protéger les connexions.</div>
      <form id="authForm">${codeField()}${errLine()}<button class="btn primary block" type="submit" id="aGo">Confirmer</button></form>
      <button class="btn ghost block" data-close>Plus tard</button>`);
    onSubmit(async () => { await call('/api/verify', { ticket, code: $('#aCode').value }); st.me = null; closeSheet(); toast('Adresse e-mail confirmée ✓'); await loadMe(); render(); });
  }
  async function forgot() {
    const o = await openInfo();
    if (!o || !o.mail) {
      // Sans envoi d'e-mails : code de déblocage remis par l'administrateur, saisi ici avec l'e-mail.
      openSheet(`<div class="sh-title">Mot de passe oublié</div>
        <div class="sh-sub">Entre ton e-mail, ton code de déblocage et ton nouveau mot de passe.</div>
        <form id="authForm" autocomplete="on">
        <div class="field"><label for="aEmail">E-mail</label><input id="aEmail" type="email" autocomplete="username" inputmode="email" autocapitalize="off" spellcheck="false" required></div>
        ${codeField()}${passField('aPass', 'Nouveau mot de passe (8 caractères minimum)', 'new-password', 'minlength="8"')}${passField('aPass2', 'Confirme le nouveau mot de passe', 'new-password')}
        ${errLine()}<button class="btn primary block" type="submit" id="aGo">Changer et me connecter</button></form>
        <button class="btn ghost block" data-act="authlogin">Revenir</button>`);
      onSubmit(async () => {
        if ($('#aPass').value !== $('#aPass2').value) throw new Error('Les deux mots de passe ne sont pas identiques.');
        const x = await call('/api/password/reset', { email: $('#aEmail').value.trim(), code: $('#aCode').value, password: $('#aPass').value, device: device(), devId: devId() });
        await signedIn(x, 'Mot de passe changé ✓');
      });
      return;
    }
    openSheet(`<div class="sh-title">Mot de passe oublié</div>
      <div class="sh-sub">Indique ton e-mail : tu recevras un code pour choisir un nouveau mot de passe.</div>
      <form id="authForm"><div class="field"><label for="aEmail">E-mail</label><input id="aEmail" type="email" autocomplete="username" inputmode="email" autocapitalize="off" required></div>
      ${errLine()}<button class="btn primary block" type="submit" id="aGo">Recevoir un code</button></form>
      <button class="btn ghost block" data-act="authlogin">Revenir</button>`);
    onSubmit(async () => {
      const email = $('#aEmail').value.trim(), r = await call('/api/password/forgot', { email, device: device(), devId: devId() });
      openSheet(`<div class="sh-title">Nouveau mot de passe</div>
        <div class="sh-sub">Si un compte existe pour <b>${esc(r.sentTo)}</b>, un code vient d'y être envoyé. Regarde aussi dans les spams.</div>
        <form id="authForm" autocomplete="on"><input type="email" autocomplete="username" value="${esc(email)}" hidden>
        ${codeField()}${passField('aPass', 'Nouveau mot de passe (8 caractères minimum)', 'new-password', 'minlength="8"')}${passField('aPass2', 'Confirme le nouveau mot de passe', 'new-password')}
        ${errLine()}<button class="btn primary block" type="submit" id="aGo">Changer et me connecter</button></form>
        <button class="btn ghost block" data-act="authforgot">Renvoyer un code</button>`);
      onSubmit(async () => {
        if ($('#aPass').value !== $('#aPass2').value) throw new Error('Les deux mots de passe ne sont pas identiques.');
        const x = await call('/api/password/reset', { ticket: r.ticket, code: $('#aCode').value, password: $('#aPass').value, device: device(), devId: devId() });
        await signedIn(x, 'Mot de passe changé ✓');
      });
    });
  }
  // Lien d'invitation reçu par e-mail : la personne choisit son mot de passe.
  function inviteFromUrl(h) {
    const m = /^#invite=([A-Za-z0-9_-]{10,40})\.(\d{6})(?:&e=([^&]*))?$/.exec(h || '');
    if (!m) return false;
    let email = ''; try { email = decodeURIComponent(m[3] || ''); } catch (e) {}
    const [, ticket, code] = m;
    openSheet(`<div class="sh-title">Bienvenue</div>
      ${email ? `<div class="sh-sub">${esc(email)}</div>` : ''}
      <form id="authForm" autocomplete="on"><input type="email" autocomplete="username" value="${esc(email)}" hidden>
      ${passField('aPass', 'Choisis ton mot de passe (8 caractères minimum)', 'new-password', 'minlength="8"')}${passField('aPass2', 'Confirme le mot de passe', 'new-password')}
      ${errLine()}<button class="btn primary block" type="submit" id="aGo">Accéder à mon espace</button></form>`);
    onSubmit(async () => {
      if ($('#aPass').value !== $('#aPass2').value) throw new Error('Les deux mots de passe ne sont pas identiques.');
      try { const x = await call('/api/password/reset', { ticket, code, password: $('#aPass').value, device: device(), devId: devId() }); await signedIn(x, 'Compte activé ✓'); }
      catch (e) { if (e.code === 'code_expired' || e.code === 'code_locked') throw new Error('Ce lien a expiré. Demande une nouvelle invitation ou utilise « Mot de passe oublié ».'); throw e; }
    });
    return true;
  }
  async function changePass() {
    await loadMe();
    const needCurrent = st.mailOn;
    openSheet(`<div class="sh-title">Changer le mot de passe</div>
      <div class="sh-sub">${needCurrent ? 'Tes autres appareils seront déconnectés : reconnecte-les avec le nouveau mot de passe.' : 'Tes autres appareils seront déconnectés.'}</div>
      <form id="authForm" autocomplete="on"><input type="email" autocomplete="username" value="${esc(st.session.user.email)}" hidden>
        ${passField('aCur', 'Mot de passe actuel' + (needCurrent ? '' : ' (facultatif)'), 'current-password').replace(' required>', needCurrent ? ' required>' : '>')}
        ${passField('aPass', 'Nouveau mot de passe (8 caractères minimum)', 'new-password', 'minlength="8"')}
        ${passField('aPass2', 'Confirme le nouveau mot de passe', 'new-password')}
        ${errLine()}<button class="btn primary block" type="submit" id="aGo">Enregistrer le nouveau mot de passe</button></form>
      <button class="btn ghost block" data-close>Annuler</button>`);
    onSubmit(async () => {
      if ($('#aPass').value !== $('#aPass2').value) throw new Error('Les deux mots de passe ne sont pas identiques.');
      await call('/api/password/change', { current: $('#aCur').value || undefined, password: $('#aPass').value });
      closeSheet(); toast('Mot de passe changé ✓');
    });
  }
  async function verifySend() {
    try { const r = await call('/api/verify/send', { device: device(), devId: devId() }); if (r.already) { toast('Adresse déjà confirmée'); return; } askVerify(r.ticket, r.sentTo || st.session.user.email); }
    catch (e) { toast(e.message); }
  }
  async function devicesSheet() {
    let list = [];
    try { list = (await call('/api/sessions', null, 'GET')).sessions; } catch (e) { toast(e.message); return; }
    openSheet(`<div class="sh-title">Appareils connectés · ${list.length}</div>
      <div class="sh-sub">Les appareils où ton compte est ouvert en ce moment.</div>
      <div class="dev-list">${list.map(s => `<div class="dev-row">${IC('devices')}<div><b>${esc(s.device || 'Appareil')}</b>${s.current ? ' <span class="tag-now">cet appareil</span>' : ''}<small>Ouvert le ${new Date(s.createdAt).toLocaleDateString(NPPrefs.loc())} · actif ${ago(s.lastSeen)}</small></div>
        ${s.current ? '' : `<button class="chip sm" data-act="devout" data-id="${esc(s.id)}">Déconnecter</button>`}</div>`).join('')}</div>
      ${list.length > 1 ? '<button class="btn danger block" style="margin-top:12px" data-act="devothers">Déconnecter tous les autres appareils</button>' : ''}
      <button class="btn ghost block" style="margin-top:6px" data-close>Fermer</button>`);
  }
  async function deleteAccount() {
    openSheet(`<div class="sh-title">Supprimer mon compte</div>
      <div class="note" style="margin-top:10px">Ton compte et toutes les données copiées en ligne seront supprimés définitivement. <b>Les données de cet appareil restent sur cet appareil.</b> Fais une sauvegarde avant si tu veux garder une copie.</div>
      <form id="authForm">${passField('aCur', 'Mot de passe', 'current-password')}
        <div class="field"><label for="aSure">Écris SUPPRIMER pour confirmer</label><input id="aSure" autocapitalize="characters" autocomplete="off" required></div>
        ${errLine()}<button class="btn danger block" type="submit" id="aGo">Supprimer définitivement</button></form>
      <button class="btn ghost block" data-close>Annuler</button>`);
    onSubmit(async () => {
      if ($('#aSure').value.trim().toUpperCase() !== 'SUPPRIMER' && $('#aSure').value.trim().toUpperCase() !== 'DELETE') throw new Error('Écris SUPPRIMER pour confirmer.');
      await call('/api/account/delete', { password: $('#aCur').value });
      await idb(['outbox'], 'readwrite', t => t.objectStore('outbox').clear()); await metaSetQuiet('syncUser', null); await metaSetQuiet('syncCursor', 0);
      saveSession(null); st.me = null; closeSheet(); render(); toast('Compte supprimé. Tes données restent sur cet appareil.');
    });
  }
  // Déconnexion : tout est d'abord envoyé au serveur, puis l'appareil est vidé. Le compte se retrouve à la prochaine connexion.
  async function logout() {
    if (!confirm('Te déconnecter de cet appareil ?')) return;
    for (let i = 0; i < 50 && st.busy; i++) await new Promise(r => setTimeout(r, 200));
    if (await countPending()) await syncNow(false);
    const left = await countPending();
    if (left && !confirm(`${left} modification${left > 1 ? 's' : ''} pas encore envoyée${left > 1 ? 's' : ''}. Une sauvegarde sera téléchargée avant de vider l'appareil. Continuer ?`)) return;
    try { await call('/api/logout', {}); } catch (e) {}
    saveSession(null); st.me = null; st.lastErr = '';
    await wipeLocal(left > 0);
    closeIfOpen(); render(); toast('Déconnecté');
  }
  async function loadMe() {
    if (!st.session) return null;
    try { const r = await call('/api/me', null, 'GET'); st.me = r; st.mailOn = !!r.mail; return r; } catch (e) { return st.me; }
  }

  /* ---------- Affichage ---------- */
  function ago(t) { if (!t) return NPPrefs.L('jamais', 'never'); const m = Math.round((Date.now() - t) / 60000); return m < 1 ? NPPrefs.L("à l'instant", 'just now') : m < 60 ? NPPrefs.L(`il y a ${m} min`, `${m} min ago`) : m < 1440 ? NPPrefs.L(`il y a ${Math.round(m / 60)} h`, `${Math.round(m / 60)} h ago`) : new Date(t).toLocaleDateString(NPPrefs.loc()); }
  // État pour le point de couleur sur le bouton Réglages : off (pas connecté), ok, wait, warn.
  function status() { if (!st.session) return 'off'; if (st.lastErr || st.needsChoice) return 'warn'; if (st.busy || st.pending) return 'wait'; return 'ok'; }
  function statusText() {
    if (!st.session) return 'Pas connecté';
    return st.busy ? 'Synchronisation…' : st.needsChoice ? 'Première synchronisation à valider' : st.lastErr ? st.lastErr : st.pending ? `${st.pending} modification${st.pending > 1 ? 's' : ''} à envoyer` : `Synchronisé ${ago(st.lastOk)}`;
  }
  const homeLine = () => '';
  const row = (ic, title, sub, act, cls = '') => `<button class="set-row ${cls}" data-act="${act}">${IC(ic)}<span><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span><i class="chev">›</i></button>`;
  function card() {
    if (!api()) return '';
    if (!st.session) return `<h2>Compte</h2>
      <div class="card set-card"><button class="btn primary block" data-act="authopen">Me connecter ou créer mon compte</button></div>`;
    const me = st.me && st.me.user ? st.me.user : st.session.user, cls = status();
    return `<h2>Compte</h2>
      <div class="card set-card">
        <div class="acct-head"><div class="avatar">${esc((st.session.user.email || '?')[0].toUpperCase())}</div><div><b>${esc(st.session.user.email)}</b>
          <small>${st.session.user.role === 'admin' ? 'Administrateur · ' : ''}${me.emailVerified ? 'adresse confirmée' : 'adresse pas encore confirmée'}</small></div></div>
        <button class="sync-line ${cls}" data-act="syncnow"><i></i><span>${esc(statusText())}</span><small>Synchroniser</small></button>
        ${me.emailVerified || !st.mailOn ? '' : row('mail', 'Confirmer mon adresse e-mail', 'Reçois un code à 6 chiffres', 'verifysend')}
        ${row('lock', 'Changer le mot de passe', st.mailOn ? '' : 'Possible sans l\'ancien sur cet appareil connecté', 'changepass')}
        ${row('logout', 'Me déconnecter de cet appareil', '', 'authlogout')}
      </div>`;
  }
  function privacy() {
    if (!api() || !st.session) return '';
    const me = st.me && st.me.user ? st.me.user : {};
    return `<h2>Confidentialité et sécurité</h2>
      <div class="card set-card">
        ${row('devices', 'Appareils connectés', 'Voir et déconnecter un appareil', 'devices')}
        ${st.mailOn && me.emailVerified ? `<label class="set-row toggle">${IC('shield')}<span><b>Code par e-mail sur un nouvel appareil</b><small>Connexion en deux étapes</small></span><input type="checkbox" id="twoStep" ${me.twoStep ? 'checked' : ''}></label>` : `<div class="set-row static">${IC('shield')}<span><b>Connexion en deux étapes</b><small>Disponible quand l'envoi d'e-mails sera activé et ton adresse confirmée</small></span></div>`}
        ${row('download', 'Télécharger toutes mes données', 'Sauvegarde complète (.json)', 'backup')}
        ${row('trash', 'Supprimer mon compte', 'Les données de cet appareil sont gardées', 'delaccount', 'danger')}
        <div class="note" style="padding:10px 4px 2px">Tes données sont rangées sur ton compte, séparées de celles des autres comptes. Le mot de passe n'est jamais stocké en clair.</div>
      </div>`;
  }
  function bindSettings() {
    const t = document.getElementById('twoStep');
    if (t) t.onchange = async () => { try { await call('/api/settings', { twoStep: t.checked }); if (st.me) st.me.user.twoStep = t.checked; toast(t.checked ? 'Connexion en deux étapes activée' : 'Connexion en deux étapes désactivée'); } catch (e) { t.checked = !t.checked; toast(e.message); } };
  }
  function refreshUi() {
    const g = document.getElementById('gearDot'); if (g) g.className = 'gear-dot ' + status();
    const a = document.activeElement;
    if (typeof S !== 'undefined' && S.tab === 'settings' && !sheetOpen() && !(a && /INPUT|SELECT|TEXTAREA/.test(a.tagName))) {
      const y = window.scrollY; render(); window.scrollTo(0, y);
    }
  }

  /* ---------- Déclencheurs ---------- */
  let soon = null, bound = false;
  function schedule() { clearTimeout(soon); soon = setTimeout(() => syncNow(false), 2500); }
  function bindTriggers() {
    if (bound) return; bound = true;
    window.addEventListener('online', () => syncNow(false));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(false); });
    st.timer = setInterval(() => { if (document.visibilityState === 'visible') syncNow(false); }, 60000);
  }
  function start() {
    countPending().then(refreshUi);
    if (!st.session) { openInfo(); return; }
    bindTriggers(); syncNow(false); loadMe().then(refreshUi);
  }
  const actions = {
    authopen: () => openLogin(),
    authlogin: () => openLogin('login'),
    authsignup: () => openLogin('signup'),
    authforgot: forgot,
    authlogout: logout,
    changepass: changePass,
    verifysend: verifySend,
    devices: devicesSheet,
    async devout(t) { try { await call('/api/sessions/revoke', { id: t.dataset.id }); toast('Appareil déconnecté'); devicesSheet(); } catch (e) { toast(e.message); } },
    async devothers() { if (!confirm('Déconnecter tous tes autres appareils ? Il faudra t\'y reconnecter.')) return; try { await call('/api/sessions/revoke', { others: true }); toast('Autres appareils déconnectés'); devicesSheet(); } catch (e) { toast(e.message); } },
    delaccount: deleteAccount,
    syncnow: () => st.session ? syncNow(true) : openLogin(),
    async syncsend() { await exportBackup(); await linkTo(true); },
    async syncreplace() {
      if (!confirm('Les fiches de cet appareil seront remplacées par celles du compte en ligne. La sauvegarde va être téléchargée d\'abord. Continuer ?')) return;
      await exportBackup(); await replaceLocal();
    },
    synclater() { st.needsChoice = 'later'; closeSheet(); toast('Synchronisation en pause sur cet appareil'); }
  };

  window.NPSync = {
    tracked, entry, start, schedule, card, privacy, bindSettings, homeLine, status, actions,
    get signedIn() { return !!st.session; },
    get isAdmin() { return !!(st.session && st.session.user && st.session.user.role === 'admin'); },
    admin: {
      users: () => call('/api/admin/users', null, 'GET'),
      create: (email, password, name) => call('/api/admin/users', { email, password: password || undefined, name }),
      invite: id => call('/api/admin/users/invite', { id }),
      state: (id, disabled) => call('/api/admin/users/state', { id, disabled }),
      logoutAll: id => call('/api/admin/users/logout', { id }),
      rename: (id, name) => call('/api/admin/users/name', { id, name }),
      data: id => call('/api/admin/users/data?id=' + encodeURIComponent(id), null, 'GET'),
      reset: (id, password) => call('/api/admin/users/password', { id, password }),
      scoring: (from, to) => call('/api/admin/scoring?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to), null, 'GET')
    },
    get enabled() { return !!api(); },
    get mailOn() { return !!st.mailOn; },
    inviteFromUrl,
    _state: st, syncNow
  };
})();
