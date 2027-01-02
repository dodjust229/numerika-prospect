/* Pulse Work · formation d'entrée (écrans) : Alexa, cinq vidéos, une question après chacune, le petit test, puis l'app s'ouvre.
 * Ce fichier est public : aucune question ni réponse ici. Tout vient du serveur, qui corrige, note et ouvre l'accès.
 * Hors connexion : les vidéos déjà chargées se regardent, les réponses du test sont gardées et partent au retour du réseau. */
'use strict';
(function () {
  const h = s => esc(s).replace(/« /g, '«\u00a0').replace(/ ([»?!:;])/g, '\u00a0$1'), L = ['A', 'B', 'C'], COUL = { gray: '#7f838d', blue: '#7aa2e8', green: '#62c792' };
  const HORS = 'Pas de connexion. Ta réponse est gardée, je la corrige dès que tu es de nouveau en ligne.', PANNE = "Je n'arrive pas à lire ta réponse. Choisis plutôt une de celles-ci.", RESEAU = 'Pas de connexion. Réessaie dès que tu captes.';
  const duree = d => d < 60 ? d + ' secondes' : Math.floor(d / 60) + ' min ' + String(d % 60).padStart(2, '0');
  const X = () => NPSync.training, moi = () => (NPSync._state.session || { user: {} }).user, net = e => e && e.code === 'net';
  let el = null, apercu = false, D = null, T = null, E = { s: 'charge' }, minut = null, cle = '', poll = null;
  const q$ = s => el && el.querySelector(s);

  /* ---------- Ce qui est gardé sur le téléphone : l'état reçu et le test en cours ---------- */
  const garde = () => { try { localStorage.setItem(cle, JSON.stringify({ D, T, vu: E.vu })); } catch (e) {} };
  const reprend = () => { try { const x = JSON.parse(localStorage.getItem(cle) || 'null') || {}; D = x.D || null; T = x.T || null; E = { s: 'charge', vu: x.vu }; } catch (e) { D = T = null; E = { s: 'charge' }; } };

  /* ---------- Vidéos et voix : téléchargées une fois, gardées, puis lues depuis le téléphone ---------- */
  const NOM = 'np-media-formation', clef = f => new URL('formation-media/' + f, location.href).href, urls = {}, enCours = {}, suivi = {};
  async function media(f) {
    if (urls[f]) return urls[f];
    if (!enCours[f]) enCours[f] = (async () => {
      const c = window.caches ? await caches.open(NOM).catch(() => null) : null;
      let b = null; const hit = c && await c.match(clef(f)).catch(() => null);
      if (hit) b = await hit.blob();
      else { b = await X().fichier(f, p => { suivi[f] = p; avance(f); }); if (c) await c.put(clef(f), new Response(b, { headers: { 'Content-Type': b.type } })).catch(() => {}); }
      return (urls[f] = URL.createObjectURL(b));
    })().finally(() => { delete enCours[f]; });
    return enCours[f];
  }
  const dAvance = f => { if (f) media(f).catch(() => {}); };
  const avance = f => { const i = q$('.f-charge i'); if (i && i.dataset.f === f) i.style.width = Math.round(100 * (suivi[f] || 0)) + '%'; };
  async function menage() { // une vidéo corrigée change de nom : l'ancienne est retirée
    if (!window.caches || !D) return; const ok = [...D.videos.map(v => v.f), ...Object.values(D.voix || {})].map(clef);
    try { const c = await caches.open(NOM); for (const r of await c.keys()) if (!ok.includes(r.url)) await c.delete(r); } catch (e) {}
  }
  const LECT = document.createElement('video'); LECT.playsInline = true; LECT.setAttribute('playsinline', ''); LECT.preload = 'auto';
  let son = null, dite = null;
  const tais = () => { if (son) { son.pause(); son = null; } LECT.pause(); };
  function dire(n) { const f = D && D.voix && D.voix[n]; if (!f) return null; tais(); const a = son = new Audio(); const go = u => { if (son === a) { a.src = u; a.play().catch(() => {}); } }; if (urls[f]) go(urls[f]); else media(f).then(go).catch(() => {}); return a; }
  function parle() { const k = E.s === 'reussite' ? 'reussi' : E.s === 'echec' && !E.revu ? 'rate' : null; if (k && k !== dite) dire(k); dite = k; }

  /* ---------- Serveur ---------- */
  const recoit = e => { D = e; NPFormation.poids = Object.fromEntries(e.videos.map(v => [v.f, v.o])); if (!apercu) NPSync.setAccess(e.access); garde(); };
  async function charge() {
    try { recoit(await X().etat()); if (T && T.id && !T.fini && T.id !== D.encours) { T = null; garde(); } menage(); return true; } // le serveur fait foi : un test remis à zéro ou déjà noté n'est pas repris
    catch (e) { if (!D) va({ s: 'coupe', dit: net(e) ? RESEAU : e.message }); return false; }
  }
  // Les réponses touchées partent en arrière-plan ; ce qui ne part pas attend le réseau.
  let pousse = null;
  const reste = () => (T ? Object.keys(T.loc).filter(n => !T.loc[n].ok) : []);
  function envoie() {
    if (!pousse) pousse = (async () => {
      for (const n of reste()) {
        const r = T.loc[n], x = await X().answer({ id: T.id, n: +n, ...(r.text != null ? { text: r.text, fin: true } : { pick: r.pick }) }).catch(e => { if (e.status === 409 && e.code === 'fini') return { fait: true }; throw e; });
        if (x.panne) { delete T.loc[n]; Object.assign(T.q[n - 1], { r: { t: r.text, panne: true, o: x.o } }); T.panne = +n; } else { r.ok = 1; T.q[n - 1].r = { fait: true }; }
        garde();
      }
    })().finally(() => { pousse = null; });
    return pousse;
  }
  const faite = n => !!(T.loc[n] || (T.q[n - 1].r && T.q[n - 1].r.fait));

  /* ---------- Navigation ---------- */
  function va(p) { clearTimeout(minut); tais(); Object.assign(E, p); rend(); const v = q$('.f-vue'); if (v) v.scrollTop = 0; parle(); garde(); }
  const VIDE = { pick: null, ecrit: false, txt: '', corr: null, attend: false, dit: '' };
  const nv = () => D.videos.length, exigeV = () => apercu || D.video, exigeT = () => apercu || D.test;
  function depart() { // où reprendre
    if (D.access === 'bloque') return va({ s: 'bloque' });
    if (!apercu && D.access === 'ouvert') return entre();
    if (T && T.fini) return va({ s: T.fini.reussi ? 'reussite' : 'echec' });
    if (D.bilan && !T) return va({ s: 'echec', revu: true });
    va({ s: !D.vus && !E.vu && !D.encours && !T ? 'accueil' : 'parcours' });
    dAvance(D.voix && D.voix.accueil); if (D.vus < nv() && exigeV()) dAvance(D.videos[D.vus].f);
  }

  const alexa = t => `<div class="f-qui"><span role="img" aria-label="Alexa"></span><p>${t}</p></div>`;
  const erreurs = b => b.erreurs.map(x => `<div class="f-err"><b>${h(x.q)}</b><p class="b">${h(x.b)}</p><p>${h(x.e)}</p></div>`).join('');
  const bilan = () => (T && T.fini) || D.bilan;
  const boite = (ro = '') => `<textarea id="fEcrit" maxlength="600" aria-label="Ta réponse" placeholder="Écris comme tu le dirais au téléphone" ${ro}>${esc(E.txt)}</textarea>`;
  const vues = {
    charge: () => [`<div class="f-salut"><div class="f-scene petite"><img src="salut/pose.webp" alt=""></div></div>`, ''],
    coupe: () => [`<div class="f-salut"><p class="f-dit" style="text-align:left">${h(E.dit)}</p></div>`, `<button class="f-btn p" data-f="recharge">Réessayer</button>`],
    bloque: () => [`<div class="f-salut"><h1>Ton accès est fermé.</h1><p class="f-sous">Appelle Kevin.</p></div>`, `<button class="f-btn" data-f="recharge">Réessayer</button>`],
    accueil() {
      const fixe = typeof salutStill === 'function' && salutStill();
      return [`<div class="f-salut"><div class="f-scene">${fixe ? '<img src="salut/pose.webp" alt="Alexa te salue">' : '<video id="fHello" muted playsinline autoplay preload="auto" poster="salut/debut.webp" src="salut/salut.webm"></video>'}<div class="f-bulle">Salut, moi c'est Alexa.</div></div><h1 class="f-dire" id="fDire" aria-live="polite">Je serai ton assistante pendant cette formation.</h1></div>`,
        `<button class="f-btn p" data-f="ecouter">Écouter Alexa</button><button class="f-lien" data-f="parcours">Commencer sans le son</button>`];
    },
    parcours() {
      const n = D.vus, V = exigeV(), enc = !!(D.encours || (T && T.id && !T.fini)), et = (i, t, s, ico) => { const f = i < n || (i === nv() && D.reussi), ici = !f && (i === n || (i === nv() && !V)); return `<li class="${f ? 'fait' : ici ? 'ici' : 'ferme'}"><i>${f ? '✓' : ico}</i><div><b>${h(t)}</b><small>${f ? 'Réussi' : ici ? s : 'Fermé'}</small></div></li>`; };
      const fini = !V || n >= nv();
      return [`<h1>Ton parcours</h1><ol class="f-fil">${V ? D.videos.map((v, i) => et(i, v.t, `Vidéo de ${duree(v.d)} et une question`, i + 1)).join('') : ''}${exigeT() ? et(nv(), 'Le petit test', `${D.nb} situations, ${D.seuil} pour réussir`, V ? nv() + 1 : 1) : ''}<li class="ferme"><i>◎</i><div><b>Pulse Work</b><small>Fermé</small></div></li></ol>`,
        (fini ? `<button class="f-btn p" data-f="${enc ? 'go' : 'test'}">${enc ? 'Reprendre le petit test' : 'Passer le petit test'}</button>` : `<button class="f-btn p" data-f="video" data-v="${n}">Regarder « ${h(D.videos[n].t)} »</button>`) + (apercu && (n || D.encours || D.reussi) ? '<button class="f-lien" data-f="zero">Recommencer au début</button>' : '')];
    },
    video() {
      const v = D.videos[E.v];
      return [`<div class="f-film" id="fFilm"><div class="f-prog"><i id="fProg"></i></div><div class="f-fin" id="fFin"></div></div>`,
        `<div class="f-trio"><button class="f-btn" id="fPrec" aria-label="Reculer de 5 secondes">‹</button><button class="f-btn" id="fPause">Lire</button><button class="f-btn" id="fSuiv" aria-label="Avancer de 5 secondes">›</button></div>`, v];
    },
    quiz() {
      const q = E.quiz, p = E.pick, bon = E.bon;
      return [alexa(`La question sur « ${h(D.videos[E.v].t)} »`) + `<p class="f-q">${h(q.q)}</p><div>${q.o.map((o, i) => `<button class="f-rep ${p === i ? (E.attend ? 'on' : bon ? 'ok' : E.dit ? 'ko' : 'on') : ''}" data-f="choix" data-i="${i}" ${bon || E.attend ? 'disabled' : ''}><u>${L[i]}</u><span>${h(o)}</span>${q.c ? `<em style="background:${COUL[q.c[i]] || '#7f838d'}"></em>` : ''}</button>`).join('')}</div>${bon ? '<p class="f-dit" role="status">Oui, c\'est ça.</p>' : E.dit ? `<p class="f-dit" role="status">${h(E.dit)}</p>` : ''}`,
        bon ? `<p class="f-suite"><span>${E.retour ? 'Retour à ton résultat' : D.vus < nv() ? 'Vidéo suivante : ' + h(D.videos[D.vus].t) : exigeT() ? 'Place au petit test' : 'Pulse Work s\'ouvre'}</span><i></i></p>` : E.dit && E.dit !== RESEAU ? `<button class="f-btn" data-f="video" data-v="${E.v}">Revoir la vidéo</button>` : ''];
    },
    test: () => [alexa('Le petit test') + `<h1>${D.nb} situations. ${D.seuil} bonnes réponses, et Pulse Work s'ouvre.</h1><p class="f-sous">Quand tu dois parler au client, tu peux écrire ta propre réponse.</p>${E.dit ? `<br><p class="f-dit" role="status">${h(E.dit)}</p>` : ''}`, `<button class="f-btn p" data-f="go" ${E.attend ? 'disabled' : ''}>Commencer</button>`],
    question() {
      const q = T.q[E.i], n = q.n, r = E.corr, tete = `<div class="f-ticks" role="img" aria-label="Situation ${n} sur ${T.q.length}">${T.q.map((_, i) => `<i class="${i === E.i ? 'on' : faite(i + 1) ? 'ok' : ''}"></i>`).join('')}</div><div class="f-croq"><svg viewBox="0 52 360 192" aria-hidden="true">${q.im}</svg></div><p class="f-q">${h(q.q)}</p>`;
      const choix = (o, mot) => o.map((x, i) => `<button class="f-rep ${mot ? 'mot' : ''} ${E.pick === i ? 'on' : ''}" data-f="touche" data-i="${i}" aria-pressed="${E.pick === i}"><u>${L[i]}</u><span>${mot ? '«\u00a0' + h(x) + '\u00a0»' : h(x)}${!mot && q.s && q.s[i] ? `<small>${h(q.s[i])}</small>` : ''}</span></button>`).join('');
      const val = `<button class="f-btn p" data-f="valider" ${E.pick == null ? 'disabled' : ''}>Valider</button>`, suiv = `<button class="f-btn p" data-f="suivante">${T.q.every(x => x.n === n || faite(x.n)) ? 'Voir mon résultat' : 'Situation suivante'}</button>`;
      let c = '', b = '';
      if (r === 'hors') { c = `<p class="f-dit" role="status">${h(HORS)}</p>`; b = suiv; }
      else if (r && r.panne) { c = `<p class="f-dit" role="status">${h(PANNE)}</p>` + choix(r.o, 1); b = val; }
      else if (r && r.p) {
        const k = r.p.filter(Boolean).length;
        c = boite(r.fait ? 'readonly' : '') + `<ul class="f-pts">${r.pts.map((p, i) => `<li class="${r.p[i] ? 'y' : ''}">${h(p)}</li>`).join('')}</ul><p class="f-dit" role="status">${r.ok ? (k === r.p.length ? 'Validé, les trois points y sont.' : `Validé. Pour faire encore mieux, ${h(r.conseil)}.`) : r.fait ? "Ce n'est pas encore ça. On continue, tu verras la réponse à la fin." : `Presque. ${h(r.conseil[0].toUpperCase() + r.conseil.slice(1))}, puis valide encore.`}</p>`;
        b = r.fait ? suiv : `<button class="f-btn p" data-f="corriger" ${E.attend ? 'disabled' : ''}>${E.attend ? 'Alexa lit ta réponse…' : 'Valider'}</button>`;
      }
      else if (q.k === 'g') { c = choix(q.o); b = val; }
      else if (q.k === 'e' || E.ecrit) { c = boite(E.attend ? 'readonly' : '') + (E.dit ? `<p class="f-dit" role="status">${h(E.dit)}</p>` : ''); b = `<button class="f-btn p" data-f="corriger" id="fVE" ${E.attend || E.txt.trim().length < 12 ? 'disabled' : ''}>${E.attend ? 'Alexa lit ta réponse…' : 'Valider'}</button>${q.k === 'p' && !E.attend ? '<button class="f-lien" data-f="retourchoix">Choisir une réponse prête</button>' : ''}`; }
      else { c = choix(q.o, 1) + '<button class="f-btn" data-f="ecrire">Écrire ma propre réponse</button>'; b = val; }
      return [tete + c, b];
    },
    fin: () => [`<div class="f-salut"><div class="f-scene petite"><img src="salut/pose.webp" alt=""></div><h1>Je regarde tes réponses.</h1></div>`, ''],
    attente() { const k = Math.max(1, reste().length); return [alexa('Le petit test') + `<h1>Il me reste ${k > 1 ? k + ' réponses' : 'une réponse'} à corriger.</h1><p class="f-sous">Reviens avec une connexion. Tes réponses sont gardées.</p>`, `<button class="f-btn p" data-f="retourligne">Je suis de nouveau en ligne</button>`]; },
    reussite() { const b = bilan(); return [`<div class="f-salut"><div class="f-scene petite"><img src="salut/pose.webp" alt="Alexa te félicite"></div><h1>Bravo, c'est réussi.</h1>${b ? `<p class="f-note" style="margin-top:14px!important">${b.note}<small> / ${D.nb}</small></p><p class="f-sous">Ton résultat part par e-mail.</p>` : ''}</div>${b && b.erreurs.length ? `<h2>À retenir</h2>${erreurs(b)}` : ''}`, `<button class="f-btn p" data-f="entre">${apercu ? 'Fermer' : 'Entrer dans Pulse Work'}</button><button class="f-lien" data-f="redire">Réécouter Alexa</button>`]; },
    echec() {
      const b = bilan(), vs = [...new Set(b.erreurs.map(x => x.v))].sort();
      return [alexa(D.echecs > 1 && !apercu ? 'Kevin est prévenu, il va t\'appeler.' : 'Pas encore.') + `<p class="f-note">${b.note}<small> / ${D.nb}</small></p><p class="f-sous">Il t'en faut ${D.seuil}.</p><h2>À revoir</h2>${vs.map(v => `<div class="f-vid"><span><b>${v}. ${h(D.videos[v - 1].t)}</b></span><button class="f-btn" data-f="revoir" data-v="${v - 1}">${D.revoir.includes(v) ? 'Revoir' : 'Revu ✓'}</button></div>`).join('')}<h2>Ce qui a coincé</h2>${erreurs(b)}${E.dit ? `<br><p class="f-dit" role="status">${h(E.dit)}</p>` : ''}`,
        `<button class="f-btn p" data-f="go" ${D.revoir.length || E.attend ? 'disabled' : ''}>Repasser le test</button><button class="f-lien" data-f="redire">Réécouter Alexa</button>`];
    }
  };
  function rend() {
    if (!el) return;
    const [a, b, v] = vues[E.s](); q$('.f-vue').innerHTML = a; q$('.f-bas').innerHTML = b || '';
    if (E.s === 'video') film(v);
    const x = q$('#fHello'); if (x) x.onerror = () => { x.outerHTML = '<img src="salut/pose.webp" alt="Alexa te salue">'; };
  }

  function film(v) {
    const m = LECT, fin = q$('#fFin'), P = t => { const b = q$('#fPause'); if (b) b.textContent = t; }, titre = `<h1>${E.v + 1}. ${h(v.t)}</h1>`, ici = E.v;
    q$('#fFilm').prepend(m); m.setAttribute('aria-label', `Vidéo ${E.v + 1}, ${v.t}`); m.removeAttribute('src'); m.load();
    const lire = () => { fin.hidden = false; fin.innerHTML = `<button class="f-gros" id="fLire" aria-label="Lancer la vidéo"><svg width="30" height="30" viewBox="0 0 30 30"><path d="M8 4l18 11L8 26z" fill="#03121f"/></svg></button>${titre}`; q$('#fLire').onclick = go; };
    const go = () => { if (!m.src) return; fin.hidden = true; m.play().catch(() => { if (q$('#fFin') === fin) lire(); }); };
    const encore = () => E.s === 'video' && E.v === ici && q$('#fFin') === fin;
    const pret = u => { if (!encore()) return; m.src = u; if (E.auto) { E.auto = false; go(); } else lire(); };
    const tente = () => {
      if (urls[v.f]) return pret(urls[v.f]);
      fin.hidden = false; fin.innerHTML = `${titre}<div class="f-charge" role="progressbar" aria-label="Chargement"><i data-f="${esc(v.f)}"></i></div>`; avance(v.f);
      media(v.f).then(pret).catch(e => { if (!encore()) return; fin.innerHTML = `${titre}<p class="f-dit">${h(net(e) ? RESEAU : 'La vidéo ne se charge pas. Réessaie.')}</p><button class="f-btn" id="fRe">Réessayer</button>`; q$('#fRe').onclick = () => { E.auto = true; tente(); }; });
    };
    m.onplay = () => P('Pause'); m.onpause = () => P('Lire'); m.onended = () => { if (E.s === 'video') actes.quiz(); };
    m.ontimeupdate = () => { const b = q$('#fProg'); if (b) b.style.width = 100 * m.currentTime / (m.duration || v.d) + '%'; };
    q$('#fPause').onclick = m.onclick = () => (m.paused ? go() : m.pause());
    const saut = k => () => { if (!m.src) return; const t = Math.max(0, m.currentTime + k), max = m.duration || v.d; if (t >= max - .2) return actes.quiz(); m.currentTime = t; };
    q$('#fPrec').onclick = saut(-5); q$('#fSuiv').onclick = saut(5);
    tente();
  }

  /* ---------- Petit test ---------- */
  function ouvreQuestion(i) { const r = T.q[i].r; va({ ...VIDE, s: 'question', i, txt: (r && !r.fait && r.t) || '', ecrit: !!(r && !r.fait && r.t), corr: r && !r.fait && (r.panne || r.p) ? r : null }); }
  function prochaine() { const i = T.q.findIndex(q => !faite(q.n)); return i < 0 ? finit() : ouvreQuestion(i); }
  async function finit() {
    va({ s: 'fin' });
    try {
      await envoie();
      if (T.panne) { const n = T.panne; T.panne = 0; if (!faite(n)) return ouvreQuestion(n - 1); }
      const r = await X().finish(T.id); T = { fini: { note: r.note, reussi: r.reussi, erreurs: r.erreurs } }; recoit(r.etat);
      va({ s: r.reussi ? 'reussite' : 'echec', revu: false });
    } catch (e) {
      if (e.code === 'manque' || e.code === 'essai') { T = null; return actes.go(); } // le serveur fait foi : on reprend ce qu'il a
      va(net(e) ? { s: 'attente' } : { s: 'coupe', dit: e.message });
    }
  }

  const actes = {
    recharge: async () => { va({ s: 'charge' }); if (await charge()) depart(); else if (D) depart(); },
    parcours: () => { E.vu = 1; va({ s: 'parcours' }); if (D.vus < nv()) dAvance(D.videos[D.vus].f); },
    ecouter() {
      const a = dire('accueil'), v = q$('#fHello'); if (v) { v.currentTime = 0; v.play().catch(() => {}); }
      q$('.f-bas').innerHTML = '<button class="f-btn p" data-f="parcours">Commencer</button><button class="f-lien" data-f="ecouter">Réécouter</button>';
      if (a) a.ontimeupdate = () => { const x = (D.acc || []).filter(l => l[1] <= a.currentTime + .05).pop(), y = q$('#fDire'); if (x && y && y.textContent !== x[0]) y.textContent = x[0]; };
    },
    redire: () => dire(E.s === 'reussite' ? 'reussi' : 'rate'),
    video: b => va({ ...VIDE, s: 'video', v: +b.dataset.v, bon: false, auto: true }),
    revoir: b => va({ ...VIDE, s: 'video', v: +b.dataset.v, bon: false, retour: true, auto: true }),
    quiz() { va({ ...VIDE, s: 'quiz', quiz: D.quiz[E.v], bon: false }); if (!E.retour && E.v + 1 < nv()) dAvance(D.videos[E.v + 1].f); }, // la suivante se charge pendant la question
    async choix(b) {
      const y = q$('.f-vue').scrollTop; Object.assign(E, { pick: +b.dataset.i, attend: true, dit: '' }); rend(); q$('.f-vue').scrollTop = y;
      let r = null, dit = ''; try { r = await X().quiz(E.quiz.id, E.pick); } catch (e) { dit = net(e) ? RESEAU : e.message; }
      if (E.s !== 'quiz') return;
      if (r && r.ok) recoit(r.etat);
      Object.assign(E, { attend: false, bon: !!(r && r.ok), dit: r && !r.ok ? r.e : dit }); if (dit) E.pick = null; rend(); q$('.f-vue').scrollTop = 9999;
      if (E.bon) { clearTimeout(minut); minut = setTimeout(actes.apres, 1700); }
    },
    apres() {
      if (E.retour) return va({ ...VIDE, s: 'echec', retour: false, revu: true });
      if (D.vus < nv()) return va({ ...VIDE, s: 'video', v: D.vus, bon: false, auto: true });
      if (exigeT()) return va({ ...VIDE, s: 'test' });
      T = null; va({ s: 'reussite' });
    },
    test: () => va({ ...VIDE, s: 'test' }),
    async go() {
      if (T && T.id && !T.fini) return prochaine();
      E.attend = true; E.dit = ''; rend();
      try { const t = await X().start(); T = { id: t.id, serie: t.serie, q: t.q, loc: {} }; E.attend = false; garde(); prochaine(); }
      catch (e) { Object.assign(E, { attend: false, dit: net(e) ? RESEAU : e.message }); if (E.s === 'fin') E.s = 'test'; rend(); q$('.f-vue').scrollTop = 9999; }
    },
    touche(b) { E.pick = +b.dataset.i; const y = q$('.f-vue').scrollTop; rend(); q$('.f-vue').scrollTop = y; },
    valider() { T.loc[T.q[E.i].n] = { pick: E.pick }; garde(); envoie().catch(() => {}); prochaine(); },
    ecrire() { va({ ecrit: true, pick: null }); q$('#fEcrit').focus(); }, retourchoix: () => va({ ecrit: false }),
    async corriger() {
      const n = T.q[E.i].n, i = E.i; E.txt = q$('#fEcrit').value; E.attend = true; E.dit = ''; rend(); q$('.f-vue').scrollTop = 9999;
      try {
        const r = await X().answer({ id: T.id, n, text: E.txt }); if (E.s !== 'question' || E.i !== i) return;
        T.q[i].r = r.fait ? { fait: true } : { ...r, t: E.txt }; Object.assign(E, { attend: false, corr: r, pick: null });
      } catch (e) {
        if (E.s !== 'question' || E.i !== i) return;
        if (net(e)) { T.loc[n] = { text: E.txt }; Object.assign(E, { attend: false, corr: 'hors' }); } else Object.assign(E, { attend: false, dit: e.message });
      }
      garde(); rend(); q$('.f-vue').scrollTop = 9999;
    },
    suivante: () => prochaine(),
    retourligne: () => finit(),
    entre: () => (apercu ? ferme() : entre()),
    async zero() { if (!await NPPrefs.ask('Recommencer la formation au début ?')) return; try { recoit(await X().recommencer()); T = null; E = { s: 'charge' }; depart(); } catch (e) { toast(net(e) ? 'Hors ligne' : e.message); } },
    ferme: () => ferme(), sortir: () => NPSync.actions.authlogout()
  };

  /* ---------- Ouvrir, fermer ---------- */
  function monte(voir) {
    if (el) return; apercu = voir; cle = 'np-form:' + moi().id; reprend(); dite = null;
    el = document.createElement('div'); el.className = 'formation'; el.setAttribute('data-notr', '');
    el.innerHTML = `<div class="f-tel"><div class="f-haut"><img src="icons/pw-mark-128.png" alt=""><b>Pulse <span>Work</span></b><button data-f="${voir ? 'ferme' : 'sortir'}" ${voir ? '' : 'aria-label="Me déconnecter"'}>${voir ? 'Fermer' : NPPrefs.icon('logout')}</button></div><div class="f-vue"></div><div class="f-bas"></div></div>`;
    el.addEventListener('click', e => { const b = e.target.closest('button[data-f]'); if (b && !b.disabled && actes[b.dataset.f]) actes[b.dataset.f](b); });
    el.addEventListener('input', e => { if (e.target.id === 'fEcrit') { E.txt = e.target.value; const b = q$('#fVE'); if (b) b.disabled = E.txt.trim().length < 12; } });
    document.body.appendChild(el); document.body.classList.add('en-formation'); if (window.NPGlobe && NPGlobe.pause) NPGlobe.pause(true);
    if (voir) history.pushState({ formation: 1 }, '', location.hash);
    if (D) depart(); else rend();
    charge().then(ok => { if (ok && el && T && T.id) envoie().catch(() => {}); if (ok && el && (E.s === 'charge' || (!T && ['accueil', 'parcours', 'bloque', 'echec'].includes(E.s)))) depart(); });
    if (!voir) poll = setInterval(verifie, 60000);
  }
  // Kevin a ouvert l'accès (ou l'a fermé) pendant que la personne regarde l'écran.
  function verifie() { if (!el || apercu || document.hidden) return; NPSync.loadMe().then(() => { if (!el || apercu || E.s === 'reussite') return; const a = NPSync.access; if (a === 'ouvert') { toast('Ton accès est ouvert ✓'); entre(); } else if ((a === 'bloque') !== (E.s === 'bloque')) actes.recharge(); }); }
  document.addEventListener('visibilitychange', () => { if (document.hidden) LECT.pause(); else verifie(); });
  window.addEventListener('online', () => { if (!el) return; if (E.s === 'attente') finit(); else if (T && T.id && reste().length) envoie().catch(() => {}); });
  window.addEventListener('popstate', () => { if (el && apercu) demonte(); });
  function demonte() {
    if (!el) return; clearTimeout(minut); clearInterval(poll); tais(); el.remove(); el = null; apercu = false; document.body.classList.remove('en-formation'); if (window.NPGlobe && NPGlobe.pause) NPGlobe.pause(false);
    Object.keys(urls).forEach(f => { URL.revokeObjectURL(urls[f]); delete urls[f]; });
  }
  function ferme() { if (T && T.fini && T.fini.reussi) { T = null; garde(); } if (history.state && history.state.formation) history.back(); demonte(); }
  function entre() { try { localStorage.removeItem(cle); } catch (e) {} demonte(); NPSync.setAccess('ouvert'); S.tab = 'home'; history.replaceState({ tab: 'home' }, '', '#home'); render(); window.scrollTo(0, 0); NPSync.syncNow(false); }

  window.NPFormation = { ouvre: () => monte(false), voir: () => monte(true), ferme: demonte, get actif() { return !!el; } };
})();
