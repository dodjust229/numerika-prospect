/* Pulse Work (ex-Numérika Prospect) — suivi d'appels hors connexion. Données : IndexedDB, sur le téléphone uniquement. */
'use strict';

/* ---------- Constantes ---------- */
// Les clés d'origine sont gardées (données déjà enregistrées) ; libellés et couleurs suivent le cahier des charges.
const STATUS = {
  nouveau:      { label: 'À traiter',              cls: 'b-gray',   g: 'traiter' },
  pasjoint:     { label: 'Sans réponse',           cls: 'b-gray',   g: 'traiter' },
  rappeler:     { label: 'À rappeler',             cls: 'b-gray',   g: 'traiter' },
  invalide:     { label: 'Numéro invalide',        cls: 'b-gray',   g: 'traiter' },
  interesse:    { label: 'Intéressé',              cls: 'b-green',  g: 'chaud' },
  rdvev:        { label: 'RDV éventuel',           cls: 'b-yellow', g: 'chaud' },
  qualifie:     { label: 'Prospect qualifié',      cls: 'b-blue',   g: 'rdv' },
  grille:       { label: 'Chaud · grille envoyée', cls: 'b-yellow', g: 'chaud' },
  rdv:          { label: 'Rendez-vous pris',       cls: 'b-blue',   g: 'rdv' },
  client:       { label: 'Client converti',        cls: 'b-green',  g: 'converti' },
  paye:         { label: 'Client payé',            cls: 'b-violet', g: 'paye' },
  pasinteresse: { label: 'Refusé',                 cls: 'b-red',    g: 'refuse' },
  equipe:       { label: 'Refusé · déjà équipé',   cls: 'b-red',    g: 'refuse' }
};
const GROUPS = { traiter: 'À traiter / non qualifiés', chaud: 'Prospects chauds', rdv: 'Rendez-vous', converti: 'Clients convertis', paye: 'Clients payés', refuse: 'Refusés' };
const CLOSED = ['client', 'paye', 'equipe', 'pasinteresse', 'invalide'];
const OUTCOMES = [
  { k: 'pasrepondu',   label: 'Pas répondu',      sub: 'Sonne sans réponse',  status: 'pasjoint',     needs: 'opt' },
  { k: 'rappeler',     label: 'À rappeler',       sub: 'Date et heure',       status: 'rappeler',     needs: 'callback' },
  { k: 'interesse',    label: 'Intéressé',        sub: 'Sans rendez-vous',    status: 'interesse',    needs: 'opt' },
  { k: 'rdvev',        label: 'RDV éventuel',     sub: 'Fera signe, sans date', status: 'rdvev',      needs: 'opt' },
  { k: 'qualifie',     label: 'Prospect qualifié', sub: 'A accepté un RDV',   status: 'qualifie',     needs: 'rdvopt' },
  { k: 'rdv',          label: 'Rendez-vous pris', sub: 'Date et lieu',        status: 'rdv',          needs: 'rdv' },
  { k: 'grille',       label: 'Grille envoyée',   sub: 'Attend son retour',   status: 'grille',       needs: 'opt' },
  { k: 'pasinteresse', label: 'Refuse',           sub: 'Ne pas insister',     status: 'pasinteresse' },
  { k: 'equipe',       label: 'A déjà un site',   sub: 'Refus, déjà équipé',  status: 'equipe' },
  { k: 'invalide',     label: 'Mauvais numéro',   sub: 'Hors service',        status: 'invalide' },
  { k: 'client',       label: 'Client converti',  sub: 'A accepté',           status: 'client' },
  { k: 'paye',         label: 'Paiement reçu',    sub: 'Client payé',         status: 'paye' },
  { k: 'note',         label: 'Simple note',      sub: 'Sans changer le statut', status: null, needs: 'opt' }
];
// Entrée de journal « statut changé à la main » : pas un appel, mais garde l'historique.
const isCall = c => c.outcome !== 'note' && c.outcome !== 'statut';
const OUT = Object.fromEntries(OUTCOMES.map(o => [o.k, o]));
// Objectif du jour : 5 paliers seulement. L'objectif de chaque journée est gardé à part (goalHist),
// changer celui d'aujourd'hui ne touche pas aux journées précédentes.
const GOALS = [20, 50, 80, 100, 110];
const snapGoal = n => GOALS.reduce((b, g) => Math.abs(g - n) < Math.abs(b - n) ? g : b, GOALS[0]);
const goalFor = day => snapGoal((S.goalHist || {})[day] || S.dailyGoal || 20);
const goalToday = () => goalFor(dayKey(new Date()));
OUT.statut = { k: 'statut', label: 'Statut changé à la main', status: null };
const CHANNELS = { sortant: "J'ai appelé", entrant: "Il m'a rappelé", whatsapp: 'WhatsApp' };
const CH_LABEL = { ...CHANNELS, manuel: 'Modifié à la main' };
const QUICK_NOTES = ['Parler au responsable', 'Rappeler après 15 h', 'Envoyer la grille sur WhatsApp', 'Veut voir des exemples', 'Budget serré', 'Occupé, rappeler', 'A demandé un devis', 'Site en maintenance'];
const DEFAULT_DOMAINS = ['Immobilier', "Salles d'événements", 'Restauration', 'Commerce', 'Santé', 'Éducation', 'Autre'];

/* ---------- IndexedDB ---------- */
let db;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('numerika-prospect', 2);
    r.onupgradeneeded = e => {
      const d = r.result;
      if (e.oldVersion < 1) {
        d.createObjectStore('prospects', { keyPath: 'id' });
        const c = d.createObjectStore('calls', { keyPath: 'id' });
        c.createIndex('prospectId', 'prospectId');
        d.createObjectStore('meta', { keyPath: 'key' });
      }
      // v2 (lot 2) : file des modifications à envoyer au compte. Les données existantes ne sont pas touchées.
      if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { keyPath: 'k' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function tx(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
    t.onerror = () => rej(t.error);
  });
}
const getAll = s => tx(s, 'readonly', st => st.getAll());
// Toute écriture laisse aussi une trace dans « outbox » (même transaction) pour l'envoi au serveur.
function write(s, ops) {
  const track = !!window.NPSync && db.objectStoreNames.contains('outbox');
  return new Promise((res, rej) => {
    const t = db.transaction(track ? [s, 'outbox'] : [s], 'readwrite');
    const st = t.objectStore(s), ob = track ? t.objectStore('outbox') : null; let n = 0;
    ops.forEach(o => {
      const key = o.del ? o.k : (s === 'meta' ? o.v.key : o.v.id);
      if (o.del) st.delete(o.k); else st.put(o.v);
      if (ob && NPSync.tracked(s, key)) { ob.put(NPSync.entry(s, key, o.del)); n++; }
    });
    t.oncomplete = () => { res(); if (n) NPSync.schedule(); };
    t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const put = (s, v) => write(s, [{ v }]);
const del = (s, k) => write(s, [{ k, del: true }]);
function putMany(s, arr) { return write(s, arr.map(v => ({ v }))); }

/* ---------- État ---------- */
const S = { userName: '', bossPhone: '', prospects: [], calls: [], domains: [...DEFAULT_DOMAINS], seq: 0, lastBackup: null,
  tab: 'home', dailyGoal: 20, todayDomain: 'Tous', listDomain: 'Tous', listStatus: 'tous', listCity: 'Toutes', listPrio: 'Toutes', listPeriod: 'tout', listQuery: '', listSort: 'num', whoQuery: '',
  statPeriod: '1', statFrom: '', statTo: '' };
const LIST_KEYS = ['listDomain', 'listStatus', 'listCity', 'listPrio', 'listPeriod', 'listQuery', 'listSort'];
const saveFilters = () => saveMeta('listFilters', Object.fromEntries(LIST_KEYS.map(k => [k, S[k]])));
async function loadAll() {
  S.prospects = await getAll('prospects');
  S.calls = await getAll('calls');
  const meta = await getAll('meta');
  const m = Object.fromEntries(meta.map(x => [x.key, x.value]));
  S.domains = Array.isArray(m.domains) ? m.domains : [...DEFAULT_DOMAINS];
  S.seq = m.seq || S.prospects.reduce((a, p) => Math.max(a, p.num || 0), 0);
  S.lastBackup = m.lastBackup || null;
  S.dailyGoal = m.dailyGoal ? snapGoal(m.dailyGoal) : 20;
  S.goalHist = m.goalHist || {};
  S.catalog = Array.isArray(m.catalog) ? m.catalog : null;
  S.waTpl = m.waTpl && typeof m.waTpl === 'object' ? m.waTpl : null;
  S.bossPhone = m.bossPhone || '';
  if (m.listFilters) LIST_KEYS.forEach(k => { if (m.listFilters[k] !== undefined) S[k] = m.listFilters[k]; });
  // Le prénom vient du compte (reçu du serveur), jamais deviné par l'appareil.
  S.userName = typeof m.userName === 'string' ? m.userName : '';
  S.domainsGone = Array.isArray(m.domainsGone) ? m.domainsGone : [];
  S.domains = S.domains.filter(d => !S.domainsGone.includes(d) || S.prospects.some(p => p.domain === d));
  for (const p of S.prospects) if (p.domain && !S.domains.includes(p.domain)) S.domains.push(p.domain); // v35 : niche d'une fiche envoyée par l'administrateur
  S.ph = Object.fromEntries(Object.entries(m).filter(([k, v]) => k.startsWith('ph:') && v && v.d).map(([k, v]) => [k, v]));
}
const saveMeta = (key, value) => put('meta', { key, value });
async function saveDomains() { await saveMeta('domains', S.domains); }
function ensureDomain(d) { if (d && !S.domains.includes(d)) { S.domains.push(d); if ((S.domainsGone || []).includes(d)) { S.domainsGone = S.domainsGone.filter(x => x !== d); saveMeta('domainsGone', S.domainsGone); } saveDomains(); } }
async function nextNum(wanted) {
  const used = new Set(S.prospects.map(p => p.num));
  let n = (wanted && !used.has(wanted)) ? wanted : S.seq + 1;
  while (used.has(n)) n++;
  S.seq = Math.max(S.seq, n);
  await saveMeta('seq', S.seq);
  return n;
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ---------- Téléphones (Bénin : 10 chiffres « 01 XX XX XX XX », indicatif +229) ---------- */
function normPhone(raw) {
  const s = String(raw).trim();
  let d = s.replace(/\D/g, '');
  if (!d) return '';
  const intl = s.startsWith('+') || s.startsWith('00');
  if (d.startsWith('00')) d = d.slice(2);
  if (intl || d.length > 10) {
    if (d.startsWith('229')) d = d.slice(3); else return '+' + d;
  }
  if (d.length === 8) d = '01' + d;
  return d;
}
function extractPhones(txt) {
  const out = [];
  const re = /\+?\d[\d\s.\-()]{6,}\d/g;
  let m;
  while ((m = re.exec(String(txt || '')))) {
    const n = normPhone(m[0].replace(/[()]/g, ' '));
    const ok = n.startsWith('+') ? n.length >= 10 : n.length === 10;
    if (ok && !out.includes(n)) out.push(n);
  }
  return out;
}
const isBj = n => !n.startsWith('+');
const fmtPhone = n => isBj(n) ? n.replace(/(\d{2})(?=\d)/g, '$1 ') : n;
const telHref = n => 'tel:' + (isBj(n) ? '+229' + n : n);
const waHref = n => 'https://wa.me/' + (isBj(n) ? '229' + n : n.replace(/\D/g, ''));
const vcfTel = n => isBj(n) ? '+229' + n : n;
function phoneKey(n) { const d = n.replace(/\D/g, ''); return isBj(n) ? d.slice(-8) : d.slice(-9); }
function queryDigits(q) {
  let d = String(q).replace(/\D/g, '');
  if (d.startsWith('00229')) d = d.slice(5); else if (d.startsWith('229') && d.length > 10) d = d.slice(3);
  return d;
}
function matchPhone(p, q) {
  const qd = queryDigits(q);
  if (qd.length < 3) return false;
  return (p.phones || []).some(n => {
    const d = n.replace(/\D/g, '');
    return d.includes(qd) || (qd.length >= 8 && d.endsWith(qd.slice(-8)));
  });
}

/* ---------- Utilitaires ---------- */
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
function localISO(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
const dayKey = d => localISO(d).slice(0, 10);
function fmtWhen(iso, withDay = true) {
  if (!iso) return '';
  const d = new Date(iso), now = new Date();
  const t = `${d.getHours()} h ${pad(d.getMinutes())}`;
  const diff = Math.round((new Date(dayKey(d)) - new Date(dayKey(now))) / 864e5);
  if (diff === 0) return "Aujourd'hui " + t;
  if (diff === -1) return 'Hier ' + t;
  if (diff === 1) return 'Demain ' + t;
  if (!withDay) return t;
  return d.toLocaleDateString(NPPrefs.loc(), { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + t;
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2600); }
function badge(st) { const s = STATUS[st] || STATUS.nouveau; return `<span class="badge ${s.cls}">${s.label}</span>`; }
function callsOf(id) { const l = S.calls.map((c, i) => [c, i]).filter(x => x[0].prospectId === id); return l.sort((a, b) => b[0].at.localeCompare(a[0].at) || b[1] - a[1]).map(x => x[0]); }
const byId = id => S.prospects.find(p => p.id === id);
function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function shareFile(name, text, type) {
  const f = new File([text], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [f] })) {
    try { await navigator.share({ files: [f], title: name }); return true; } catch (e) { return false; }
  }
  download(name, text, type); return true;
}
const stamp = () => localISO(new Date()).replace('T', '_').replace(':', 'h');

/* ---------- Connexion obligatoire et animation d'ouverture (v16) ---------- */
// Aucune fiche n'est visible tant que personne n'est connecté sur cet appareil. Les données du téléphone restent
// intactes derrière l'écran de connexion ; une fois connecté, la session reste ouverte même sans internet.
const isLocked = () => !!(window.NPSync && NPSync.enabled && !NPSync.signedIn);
// v35 : un commercial dont l'accès n'est pas ouvert voit la formation, et rien d'autre.
const enFormation = () => !!(window.NPFormation && window.NPSync && NPSync.signedIn && NPSync.access !== 'ouvert');
const MOTIV = [
  "Chaque appel est une nouvelle opportunité. Aujourd'hui, faisons avancer les choses.",
  'Le client de demain attend peut-être ton appel de ce matin.',
  'Un « non » te rapproche du prochain « oui ». On décroche ?',
  "Les grandes ventes commencent par une simple conversation.",
  'Ton territoire est prêt. À toi de le conquérir.',
  "La régularité bat le talent quand le talent ne décroche pas.",
  'Chaque prospect appelé est une porte qui s\'ouvre.',
  "Aujourd'hui, une seule mission : transformer les contacts en clients.",
  'Le meilleur moment pour appeler, c\'est maintenant.',
  'Derrière chaque numéro, une entreprise qui a besoin de toi.',
  'Petits appels, grands résultats. On commence ?',
  "Ton prochain client n'attend qu'un coup de fil."
];
function nextMotiv() {
  let st = null; try { st = JSON.parse(localStorage.getItem('np-motiv') || 'null'); } catch (e) {}
  if (!st || !Array.isArray(st.o) || st.i >= st.o.length || st.o.length !== MOTIV.length) {
    const o = MOTIV.map((_, i) => i); for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; }
    if (st && st.last === o[0]) o.push(o.shift());
    st = { o, i: 0 };
  }
  const k = st.o[st.i++]; st.last = k; try { localStorage.setItem('np-motiv', JSON.stringify(st)); } catch (e) {}
  return MOTIV[k];
}
function viewGate() {
  return `<section class="gate"><div class="gate-card">
    <div class="gate-logo"><img src="icons/pw-mark-128.png" alt=""></div>
    <div class="gate-name">Pulse <span>Work</span></div>
    <p class="gate-line">${esc(nextMotiv())}</p>
    <button class="gate-cta" data-act="authlogin">${NPPrefs.icon('user')}<span>Se connecter</span></button>
    <button class="gate-alt" data-act="authsignup">Créer un compte</button>
  </div></section>`;
}
let wasLocked = null;
function renderGate() {
  document.body.classList.add('locked', 'is-home');
  $('#view').innerHTML = viewGate();
  if (window.NPGlobe) { NPGlobe.setPins([]); NPGlobe.screen('home'); }
}
// Dernière présence dans l'app (np-active) : gardée pendant l'usage et à la sortie, pour savoir combien de temps il est parti.
const AWAY_MS = 30 * 6e4;
const lsGet = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, String(v)); } catch (e) {} };
const markActive = () => { if (entered && !(window.NPSync && NPSync.locked)) lsSet('np-active', Date.now()); };
// 'jour' : première ouverture du jour ; 'retour' : revenu après 30 min ou plus ; '' : sortie courte, il retrouve son écran.
function salutDue() {
  const day = lsGet('np-intro-day'), gone = Date.now() - (+lsGet('np-active') || 0);
  if (day && gone < AWAY_MS) return '';
  return day === dayKey(new Date()) ? 'retour' : 'jour';
}
/* Le salut : la collègue lève les yeux et salue, puis l'app s'ouvre toute seule. Un appui passe.
   Il se joue à la première ouverture du jour, puis à chaque retour après 30 min ou plus (app relancée ou restée ouverte). */
let entered = false;
// Safari ne lit pas la transparence du WebM : il garde l'image fixe, comme les appareils réglés sur « moins d'animations ».
const salutStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches || (/AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Android/.test(navigator.userAgent));
const salutHtml = still => `<div class="boot-core salut"><div class="salut-scene">${still ? '<img src="salut/pose.webp" alt="">' : '<video muted playsinline preload="auto" poster="salut/debut.webp" src="salut/salut.webm"></video>'}<div class="salut-bulle"></div></div><div class="boot-msg"></div></div>`;
function fadeBoot(el) { if (!el) return; el.classList.add('out'); setTimeout(() => el.remove(), 650); }
// Série : jours d'affilée avec l'objectif atteint (aujourd'hui compte dès qu'il est atteint, sinon la série court depuis hier).
function callsOn(day) { let n = 0; for (const c of S.calls) if (isCall(c) && c.at.slice(0, 10) === day) n++; return n; }
function streakDays() {
  const d = new Date(); let n = 0;
  if (callsOn(dayKey(d)) >= goalFor(dayKey(d))) n++;
  for (let i = 0; i < 400; i++) { d.setDate(d.getDate() - 1); const k = dayKey(d); if (callsOn(k) >= goalFor(k)) n++; else break; }
  return n;
}
function bootStats() {
  const now = new Date(), today = dayKey(now), y = new Date(); y.setDate(y.getDate() - 1);
  const w = new Date(); w.setDate(w.getDate() - 6); const wk = dayKey(w), mk = today.slice(0, 7);
  let rdv = 0, clients = 0, total = 0, week = 0;
  for (const c of S.calls) { if (!isCall(c)) continue; total++; const k = c.at.slice(0, 10); if (k >= wk) week++; if (k >= wk && (c.outcome === 'rdv' || c.outcome === 'qualifie')) rdv++; if (k.slice(0, 7) === mk && (c.outcome === 'client' || c.outcome === 'paye')) clients++; }
  const yc = callsOn(dayKey(y)), tier = [...GOALS].reverse().find(g => yc >= g) || 0;
  const todo = S.prospects.filter(p => p.status === 'nouveau' || (p.nextAt && p.nextType !== 'rdv' && !CLOSED.includes(p.status) && new Date(p.nextAt) <= now)).length;
  return { name: S.userName || '', streak: streakDays(), yc, tier, rdv, clients, total, week, todo, today: callsOn(today), goal: goalToday() };
}
// Saison et moment : la phrase change avec le calendrier, et s'appuie sur le meilleur fait positif du compte.
function seasonOf(d) {
  const m = d.getMonth() + 1, j = d.getDate(), wd = d.getDay();
  if (m === 12 && j <= 23) return 'noel'; if (m === 12 && j <= 25) return 'noeljour'; if (m === 12) return 'finan'; if (m === 1 && j <= 10) return 'nouvelan';
  return wd === 1 ? 'lundi' : wd === 5 ? 'vendredi' : (wd === 0 || wd === 6) ? 'weekend' : 'semaine';
}
const TAILS = {
  noel: ['Avant Noël, les entreprises bouclent leurs budgets : c\'est le moment de les appeler.', 'Les fêtes approchent, et les clients de janvier se décrochent maintenant.', 'Décembre récompense ceux qui appellent pendant que les autres ralentissent.'],
  noeljour: ['Joyeux Noël. Le bureau veille, et tes prospects seront là demain.', 'Belles fêtes. Chaque appel de cette année a compté.'],
  finan: ['Dernière ligne droite de l\'année : on la termine en beauté.', 'Les derniers jours de l\'année préparent un très beau janvier.', 'Fin d\'année : les rendez-vous pris maintenant ouvrent l\'année qui vient.'],
  nouvelan: [`Nouvelle année, nouveaux clients. ${new Date().getFullYear()} commence au téléphone.`, 'Bonne année. Les entreprises rouvrent leurs agendas : soyons les premiers.', 'Janvier, c\'est le mois où l\'on choisit ses prestataires. Appelons.'],
  lundi: ['Nouvelle semaine, nouvelles portes à ouvrir.', 'Le lundi donne le ton de la semaine. Donnons-le fort.', 'Semaine neuve, liste prête. On démarre.'],
  vendredi: ['Dernier jour de la semaine : finissons fort.', 'Vendredi : un dernier rendez-vous et la semaine est parfaite.'],
  weekend: ['Même le week-end, le bureau est prêt.', 'Week-end : quelques appels bien placés font la différence lundi.'],
  semaine: ['Le bureau est prêt. Les prospects aussi.', 'Chaque appel rapproche du prochain client.', 'Bonne énergie aujourd\'hui : la liste n\'attend que toi.', 'Un « non » rapproche du prochain « oui ».']
};
function bootFact(b) {
  const s = (k, a, z = 's') => k > 1 ? a + z : a;
  if (b.today >= b.goal) return 'Objectif du jour déjà atteint.';
  if (b.streak >= 2) return `${b.streak} jours de feu d'affilée.`;
  if (b.tier) return `Palier ${b.tier} franchi hier.`;
  if (b.clients) return `${b.clients} ${s(b.clients, 'client')} ${s(b.clients, 'signé')} ce mois-ci.`;
  if (b.rdv) return `${b.rdv} RDV ${s(b.rdv, 'décroché')} en 7 jours.`;
  if (b.today) return `Déjà ${b.today} ${s(b.today, 'appel')} aujourd'hui.`;
  if (b.week >= 10) return `${b.week} appels en 7 jours.`;
  return '';
}
function bootPick(lines) {
  let last = ''; try { last = localStorage.getItem('np-boot-last') || ''; } catch (e) {}
  const day = Math.floor(Date.now() / 864e5); let k = day % lines.length;
  if (lines.length > 1 && lines[k] === last) k = (k + 1) % lines.length;
  try { localStorage.setItem('np-boot-last', lines[k]); } catch (e) {}
  return lines[k];
}
const dayPart = d => { const h = d.getHours(); return h < 5 ? 'soir' : h < 12 ? 'matin' : h < 18 ? 'aprem' : 'soir'; };
const BACK = {
  matin: ['Te revoilà, {n} !', 'Rebonjour {n} !', 'Contente de te revoir, {n} !'],
  aprem: ['Te revoilà, {n} !', 'Bon retour, {n} !', 'Contente de te revoir, {n} !', 'Rebonjour {n} !'],
  soir: ['Te revoilà, {n} !', 'Rebonsoir {n} !', 'Contente de te revoir, {n} !', 'Bon retour, {n} !']
};
function bootHello(b, kind, d = new Date()) {
  const n = b.name ? b.name.split(' ')[0] : '', put = s => n ? s.replace('{n}', n) : s.replace(/,? \{n\}/, ''), part = dayPart(d), m = d.getMonth() + 1, j = d.getDate();
  const [lastPart, lastTxt] = lsGet('np-salut').split('|'); let s;
  if (kind === 'retour') {
    if (lastPart === 'matin' && part === 'aprem') s = 'Te revoilà, {n}. Bon après-midi !';
    else if (lastPart && lastPart !== 'soir' && part === 'soir') s = 'Te revoilà, {n}. Bonsoir !';
    else { const l = BACK[part].filter(x => x !== lastTxt); s = l[Math.floor(Math.random() * l.length)]; }
  } else s = m === 12 && (j === 24 || j === 25) ? 'Joyeux Noël {n} !' : m === 1 && j === 1 ? 'Bonne année {n} !' : { matin: 'Bonjour {n} !', aprem: 'Bon après-midi {n} !', soir: 'Bonsoir {n} !' }[part];
  lsSet('np-salut', part + '|' + s);
  return put(s);
}
// Au retour : ce qui l'attend, en une ligne, ou rien.
function backLine(b) {
  const now = new Date(), s = (k, x) => k > 1 ? x + 's' : x;
  const due = S.prospects.filter(p => p.nextAt && p.nextType !== 'rdv' && !CLOSED.includes(p.status) && new Date(p.nextAt) <= now).length;
  if (due) return `${due} ${s(due, 'rappel')} à faire maintenant.`;
  if (b.today >= b.goal) return 'Objectif du jour déjà atteint.';
  if (b.today) return `Encore ${b.goal - b.today} ${s(b.goal - b.today, 'appel')} pour ton objectif.`;
  return '';
}
function bootMsg(el, kind) {
  const box = el.querySelector('.boot-msg'); if (!box || !S.calls) return;
  const b = bootStats(), now = new Date();
  const bub = el.querySelector('.salut-bulle'); bub.textContent = bootHello(b, kind, now);
  // Sur deux lignes, la bulle se resserre autour du texte.
  requestAnimationFrame(() => { const r = document.createRange(); r.selectNodeContents(bub); const w = Math.max(0, ...[...r.getClientRects()].map(x => x.width)); if (w) bub.style.width = Math.ceil(w) + 27 + 'px'; });
  const line = kind === 'retour' ? backLine(b) : bootFact(b) || bootPick(TAILS[seasonOf(now)]);
  const date = kind === 'retour' ? '' : `<div class="bm-date">${esc(now.toLocaleDateString(NPPrefs.loc(), { weekday: 'long', day: 'numeric', month: 'long' }))}</div>`;
  box.innerHTML = date + (line ? `<h1 class="bm-head">${esc(line)}</h1>` : '');
}
let beatT = null;
function bootBeat() {
  clearInterval(beatT); let n = 0;
  const go = () => { try { if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate([18, 110, 24]); } catch (e) {} if (++n >= 2) clearInterval(beatT); };
  beatT = setTimeout(() => { go(); beatT = setInterval(go, 700); }, 1350);
}
// Après le salut (ou tout de suite) : l'app se construit et entre, une seule fois par lancement.
function enterApp(goTab, instant) {
  if (entered) return; entered = true;
  if (goTab && goTab !== S.tab && $('#sheet').classList.contains('hidden')) { S.tab = goTab; history.pushState({ tab: goTab }, '', '#' + goTab); }
  document.body.classList.remove('pre-entry');
  if (!instant) document.body.classList.add('reveal');
  render(); window.scrollTo(0, 0); markActive();
  if (!instant) setTimeout(() => document.body.classList.remove('reveal'), 900);
  if (afterEnter) { const f = afterEnter; afterEnter = null; setTimeout(f, instant || !goTab ? 0 : 500); }
}
let afterEnter = null;
// Premier démarrage après connexion (compte neuf ou nouvel appareil) : l'ouverture se joue aussi, puis l'accueil.
function firstOpening() {
  if (isLocked() || document.getElementById('boot')) return;
  if (enFormation()) { entered = true; render(); return; }
  const el = document.createElement('div'); el.id = 'boot'; el.className = 'boot';
  document.body.appendChild(el);
  entered = false; S.tab = 'home'; history.replaceState({ tab: 'home' }, '', '#home');
  render(); salut(el, 'jour', () => enterApp('home'));
}
// Barre de feu : les flammes montent avec les appels jusqu'à l'objectif.
function fireBar(pct, cls = '') {
  return `<div class="firebar ${cls}${pct >= 100 ? ' full' : ''}" style="--p:${pct}%" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><div class="fb-fill"><i class="fb-tongues"></i><i class="fb-embers"></i></div></div>`;
}
// Joue le salut dans el, après l'empreinte s'il y en a une, puis appelle done.
function salut(el, kind, done) {
  if (!el) return done();
  const still = salutStill(); let over = false, cap = 0;
  el.innerHTML = salutHtml(still); el.dataset.on = '1';
  const end = () => {
    if (over) return; over = true;
    clearTimeout(cap); clearInterval(beatT); clearTimeout(beatT); removeEventListener('keydown', key);
    lsSet('np-intro-day', dayKey(new Date()));
    el.classList.add('leave'); setTimeout(() => { done(); el.remove(); }, 380);
  };
  const key = e => { if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); end(); } };
  const play = () => {
    bootMsg(el, kind); el.classList.add('run'); bootBeat();
    el.onclick = end; addEventListener('keydown', key);
    cap = setTimeout(end, still ? 1800 : 3600); // jamais bloqué si la vidéo tarde
    const v = el.querySelector('video');
    if (v) { v.muted = true; v.onended = end; v.play().catch(() => { clearTimeout(cap); cap = setTimeout(end, 1800); }); }
  };
  if (window.NPSync && NPSync.locked) NPSync.onUnlock(() => setTimeout(play, 200)); else play();
}
// Un appel est parti de l'app il y a moins de 2 h : c'est la note d'appel qui s'ouvre, pas le salut.
const callOut = () => { try { const c = JSON.parse(lsGet('np-call') || 'null'); return !!(c && Date.now() - c.t < 2 * 36e5); } catch (e) { return false; } };
// Un texte est en train d'être écrit : on ne passe rien devant.
const typing = () => [...document.querySelectorAll('textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=search]):not(#whoQ)')].some(i => i.offsetParent && i.value !== i.defaultValue);
// L'app est restée ouverte derrière : au retour, le salut passe par-dessus et l'écran en dessous ne bouge pas.
function salutBack() {
  if (!entered || isLocked() || enFormation() || document.getElementById('boot') || callOut() || typing()) return;
  const kind = salutDue(); if (!kind) return;
  const el = document.createElement('div'); el.id = 'boot'; el.className = 'boot now';
  document.body.appendChild(el); document.body.classList.add('pre-entry');
  const f = document.activeElement;
  salut(el, kind, () => { document.body.classList.remove('pre-entry'); markActive(); if (f && f !== document.body && f.focus) f.focus({ preventScroll: true }); });
}
document.addEventListener('pointerdown', markActive, { passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) salutBack(); if (!document.getElementById('boot')) markActive(); });
window.addEventListener('pagehide', () => { if (!document.hidden) markActive(); });
// Un rappel revient dans la file à son heure, même si l'écran reste ouvert.
let dueSeen = -1;
setInterval(() => {
  if (document.hidden || isLocked() || enFormation() || !entered) return;
  if (!document.getElementById('boot')) markActive();
  const now = new Date(), n = S.prospects.filter(p => p.nextAt && p.nextType !== 'rdv' && !CLOSED.includes(p.status) && new Date(p.nextAt) < now).length;
  if (dueSeen >= 0 && n !== dueSeen && ['today', 'home'].includes(S.tab) && $('#sheet').classList.contains('hidden')) { const y = window.scrollY; render(); window.scrollTo(0, y); }
  dueSeen = n;
}, 60000);

/* ---------- Rendu principal ---------- */
function render() {
  if (LP && LP.el) { LP.redo = true; return; } // un appui long est en cours : on redessine juste après
  if (isLocked()) { wasLocked = true; if (window.NPFormation) NPFormation.ferme(); return renderGate(); }
  if (entered && enFormation()) { wasLocked = false; document.body.classList.remove('locked', 'pre-entry'); $('#view').innerHTML = ''; return NPFormation.ouvre(); }
  if (!entered) { document.body.classList.add('pre-entry'); $('#view').innerHTML = ''; return; } // rien n'est construit avant la fin du salut
  document.body.classList.remove('locked');
  if (wasLocked) { wasLocked = false; S.tab = 'home'; history.replaceState({ tab: 'home' }, '', '#home'); }
  document.querySelectorAll('.bottom button').forEach(b => b.classList.toggle('active', b.dataset.tab === S.tab));
  const gb = $('#btnSet'); if (gb) gb.classList.toggle('on', S.tab === 'settings');
  const v = $('#view');
  document.body.classList.toggle('is-home', S.tab === 'home');
  if (S.tab === 'home') v.innerHTML = viewHome();
  else if (S.tab === 'today') v.innerHTML = viewToday();
  else if (S.tab === 'list') v.innerHTML = viewList();
  else if (S.tab === 'who') v.innerHTML = viewWho();
  else if (S.tab === 'stats') v.innerHTML = viewStats();
  else if (S.tab === 'settings') v.innerHTML = viewSettings();
  else v.innerHTML = viewData();
  bindView(); hydrateAvas();
  if (window.NPGlobe) NPGlobe.screen(S.tab);
  globePins();
  navSync();
  if (S.tab === 'home' && window.NPMap) setTimeout(() => NPMap.warm(), 4000);
  v.classList.remove('enter'); void v.offsetWidth; v.classList.add('enter');
}
/* Numéro affiché = place du prospect dans la liste de son statut ; il change quand la fiche change de liste. */
function rankOf(p) {
  const same = S.prospects.filter(x => x.status === p.status).sort((a, b) => (a.nextAt || a.lastCallAt || a.createdAt || '').localeCompare(b.nextAt || b.lastCallAt || b.createdAt || '') || a.num - b.num);
  return same.indexOf(p) + 1 || '·';
}
/* Doublons : même numéro dans le même domaine. La fiche la plus suivie garde tout (appels, numéros, infos). */
function dupGroups() {
  const groups = [], seen = new Set();
  S.prospects.forEach(p => {
    if (seen.has(p.id) || !(p.phones || []).length) return;
    const keys = new Set(p.phones.map(phoneKey));
    const g = S.prospects.filter(q => q.domain === p.domain && (q.phones || []).some(n => keys.has(phoneKey(n))));
    g.forEach(q => seen.add(q.id)); if (g.length > 1) groups.push(g);
  });
  return groups;
}
async function mergeDups() {
  const groups = dupGroups(); if (!groups.length) return toast('Aucun doublon');
  const n = groups.reduce((a, g) => a + g.length - 1, 0);
  if (!await NPPrefs.ask(`Fusionner ${n} doublon${n > 1 ? 's' : ''} ? Les appels et les infos sont regroupés sur une seule fiche.`)) return;
  for (const g of groups) {
    g.sort((a, b) => callsOf(b.id).length - callsOf(a.id).length || (a.createdAt || '').localeCompare(b.createdAt || ''));
    const keep = g[0];
    for (const o of g.slice(1)) {
      keep.phones = [...new Set([...(keep.phones || []), ...(o.phones || [])])];
      for (const k of ['category', 'city', 'country', 'website', 'priority', 'problem', 'service', 'email', 'maps', 'whatsapp', 'notes', 'lat', 'lon']) if (!keep[k] && o[k]) keep[k] = o[k];
      if (o.client && !keep.client) keep.client = o.client;
      if ((o.sales || []).length) keep.sales = [...(keep.sales || []), ...o.sales];
      const moved = S.calls.filter(c => c.prospectId === o.id).map(c => Object.assign(c, { prospectId: keep.id }));
      if (moved.length) await putMany('calls', moved);
      await del('prospects', o.id); S.prospects = S.prospects.filter(x => x.id !== o.id);
    }
    await recompute(keep);
  }
  render(); toast(`${n} doublon${n > 1 ? 's' : ''} fusionné${n > 1 ? 's' : ''}`);
}
function prospectCard(p, extra = '', idx) {
  const last = p.lastSummary ? esc(p.lastSummary) : (p.problem ? esc(p.problem) : '');
  const due = p.nextAt && !CLOSED.includes(p.status) ? nextLine(p) : '';
  const phone = (p.phones || [])[0];
  return `<div class="card pros" data-open="${p.id}" data-lp="p">
    <div class="num" data-ava="${p.id}" style="${avaStyle(p)}"><span>${idx || '·'}</span></div>
    <div class="main">
      <div class="name">${esc(p.name)}</div>
      <div class="meta">${esc(p.domain)}${p.category ? ' · ' + esc(p.category) : ''}${p.city ? ' · ' + esc(p.city) : ''}</div>
      ${phone ? `<div class="meta" style="margin-top:5px"><a class="a-call" style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:9px;text-decoration:none;font-weight:700" href="${telHref(phone)}" data-calling="${p.id}" data-phone="${esc(phone)}" aria-label="Appeler ${esc(p.name)}">📞 ${fmtPhone(phone)}</a></div>` : '<div class="meta">Aucun numéro</div>'}
      <div style="margin-top:6px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">${badge(p.status)}${p.status === 'pasjoint' && p.misses >= MAX_TRIES ? `<span class="badge b-gray">${p.misses} essais</span>` : ''} ${due}${extra}</div>
      ${last ? `<div class="last">${last}</div>` : ''}
    </div></div>`;
}
function nextLine(p) {
  const late = new Date(p.nextAt) < new Date();
  const kind = p.nextType === 'rdv' ? 'RDV' : 'Rappel';
  return `<span class="due ${late ? 'late' : ''}">${late ? '⚠ ' : ''}${kind} ${fmtWhen(p.nextAt)}</span>`;
}

/* ---------- Accueil (ouverture de l'app, ou retour volontaire par le logo) ---------- */
function homeData() {
  const now = new Date(), today = dayKey(now);
  const open = S.prospects.filter(p => !CLOSED.includes(p.status));
  const callbacks = open.filter(p => p.nextAt && p.nextType !== 'rdv').sort((a, b) => a.nextAt.localeCompare(b.nextAt));
  const rdvs = S.prospects.filter(p => p.nextType === 'rdv' && p.nextAt && new Date(p.nextAt) >= new Date(now - 6 * 36e5)).sort((a, b) => a.nextAt.localeCompare(b.nextAt));
  const todo = S.prospects.filter(p => p.status === 'nouveau');
  const callsToday = S.calls.filter(c => c.at.slice(0, 10) === today && isCall(c)).length;
  const late = callbacks.filter(p => new Date(p.nextAt) < now).length;
  const f = new Date(); f.setDate(f.getDate() - 6);
  const week = periodStats({ from: dayKey(f), to: today });
  const days = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - 6 + i); return dayKey(d); });
  const perDay = days.map(d => S.calls.filter(c => isCall(c) && c.at.slice(0, 10) === d).length);
  return { callbacks, rdvs, todo, callsToday, late, week, days, perDay };
}
function homeGreeting(h) {
  const n = S.userName ? `, ${esc(S.userName)}` : '', goal = goalToday(), c = h.callsToday, hr = new Date().getHours();
  if (h.late) return h.late > 1 ? `${h.late} rappels t'attendent${n}. On s'y met ?` : `Un rappel t'attend${n}. On s'y met ?`;
  if (c >= goal) return `Objectif atteint${n} ! Chaque appel en plus est un bonus.`;
  if (c > 0) return `Déjà ${c} appel${c > 1 ? 's' : ''}${n}. Plus que ${goal - c} pour l'objectif.`;
  if (hr < 12) return `Belle journée qui commence${n}. Ton prochain client est peut-être au premier appel.`;
  if (hr < 18) return `Prêt à décrocher ton prochain client${n} ?`;
  return `Bonsoir${n}. On prépare les appels de demain ?`;
}
function viewHome() {
  const h = homeData(), now = new Date(), I = NPPrefs.icon, goal = goalToday(), streak = streakDays();
  const max = Math.max(1, ...h.perDay), pct = Math.min(100, Math.round(h.callsToday / goal * 100));
  const next = h.rdvs[0];
  const tile = (k, ic, n, label, sub, tone = '') => `<button class="h-tile ${tone}" data-hw="${k}"><span class="h-ic">${I(ic)}</span><b>${n}</b><span>${label}</span><small>${sub}</small></button>`;
  return `<section class="home">
    <div class="globe-stage" role="img" aria-label="Globe interactif"></div>
    <div class="h-intro">
      <div class="h-date">${now.toLocaleDateString(NPPrefs.loc(), { weekday: 'long', day: 'numeric', month: 'long' })}</div>
      <h1 class="h-hello">${homeGreeting(h)}</h1>
      <div class="h-goal" aria-label="Objectif du jour"><div class="h-goal-top"><span>${I('flame')}Objectif du jour</span>${streak > 1 ? `<em class="streak" title="Série">${I('flame')}${streak}</em>` : ''}<b>${h.callsToday} / ${goal}</b></div>${fireBar(pct)}</div>
    </div>
    ${!S.prospects.length && !S.calls.length ? `<aside class="h-side"><div class="card h-start">
      <span class="h-ic">${I('users')}</span><b>Ta liste de prospects</b>
      <button class="btn block primary" data-act="import">${I('download')}Importer une liste</button>
      <button class="btn block" data-act="addp">${I('plus')}Ajouter un prospect</button>
    </div></aside>` : `<aside class="h-side">
      <div class="h-grid">
        ${tile('calls', 'phone', h.callsToday, "Appels aujourd'hui", `objectif ${goal}`)}
        ${tile('todo', 'users', h.todo.length, 'Prospects à contacter', 'jamais appelés')}
        ${tile('rdv', 'calendar', h.rdvs.length, 'Prochains rendez-vous', next ? fmtWhen(next.nextAt) : 'aucun prévu', 'blue')}
        ${tile('cb', 'bell', h.callbacks.length, 'Rappels en attente', h.late ? `${h.late} en retard` : 'aucun en retard', h.late ? 'late' : '')}
      </div>
      <button class="card h-perf" data-hw="perf">
        <div class="h-perf-head"><span>Tes 7 derniers jours</span><small>Voir les stats ${I('arrow')}</small></div>
        <div class="h-perf-body">
          <div class="h-perf-kpis">
            <div><b>${h.week.calls}</b><small>appels</small></div>
            <div><b class="c-yellow">${h.week.lists.hot.length}</b><small>intéressés</small></div>
            <div><b class="c-green">${h.week.lists.client.length + h.week.lists.paid.length}</b><small>clients</small></div>
          </div>
          <div class="spark" aria-hidden="true">${h.perDay.map((n, i) => `<i class="${i === 6 ? 'now' : ''}" style="height:${Math.round(n / max * 100)}%"></i>`).join('')}</div>
        </div>
      </button>
    </aside>`}
    <div class="h-bar"><button class="h-cta" data-goto="today"><span>Lancer les appels</span>${I('arrow')}</button></div>
  </section>`;
}
function openPeople(title, sub, arr, empty) {
  openSheet(`<div class="sh-title">${title} · ${arr.length}</div><div class="sh-sub">${sub}</div>
    <div class="list" style="margin-top:12px">${arr.map((p, i) => prospectCard(p, '', i + 1)).join('') || `<div class="empty">${empty}</div>`}</div>
    <button class="btn ghost block" style="margin-top:10px" data-close>Fermer</button>`);
}
function homeOpen(k) {
  const h = homeData();
  if (k === 'calls') { S.statPeriod = '1'; return openStatList('calls'); }
  if (k === 'todo') return openPeople('Prospects à contacter', 'Pas encore appelés', h.todo.sort((a, b) => a.num - b.num), 'Tous tes prospects ont été appelés.');
  if (k === 'rdv') return openPeople('Prochains rendez-vous', 'Du plus proche au plus lointain', h.rdvs, 'Aucun rendez-vous programmé.');
  if (k === 'cb') return openPeople('Rappels en attente', 'Les retards en premier', h.callbacks, 'Aucun rappel en attente.');
  if (k === 'perf') { S.statPeriod = '7'; S.tab = 'stats'; render(); window.scrollTo(0, 0); }
}

// Lien Google Maps fiable : l'ancien format « maps/place/?q=place_id:… » n'est pas reconnu et peut ouvrir un autre lieu.
// Format officiel : maps/search/?api=1&query=…&query_place_id=… (et maps/dir/ pour l'itinéraire).
function placeId(v) { const m = String(v || '').match(/place_id:([A-Za-z0-9_-]+)/); return m ? m[1] : ''; }
function mapsUrl(v, p) {
  const pid = placeId(v), q = encodeURIComponent([p && p.name, p && zoneOf(p).label, 'Bénin'].filter(Boolean).join(', '));
  if (pid) return `https://www.google.com/maps/search/?api=1&query=${q}&query_place_id=${pid}`;
  const m = String(v || '').match(/https?:\/\/[^\s;]+/); return m ? m[0] : '';
}
function routeUrl(v, p) {
  const pid = placeId(v); if (!pid) return '';
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent([p.name, zoneOf(p).label, 'Bénin'].filter(Boolean).join(', '))}&destination_place_id=${pid}`;
}
// Zones vérifiées (coordonnées GeoNames). Un quartier inconnu retombe sur sa commune ; sans commune connue, pas de position.
const ZONES = [
  ['akpakpa', 'Akpakpa, Cotonou', 6.37204, 2.45319, 'q'], ['fidjross', 'Fidjrossè, Cotonou', 6.36106, 2.36781, 'q'], ['vedoko', 'Vêdoko, Cotonou', 6.37737, 2.38925, 'q'],
  ['agblangandan', 'Agblangandan, Sèmè-Podji', 6.36604, 2.51217, 'q'], ['godom', 'Godomey, Abomey-Calavi', 6.38948, 2.34581, 'q'],
  ['calavi', 'Abomey-Calavi', 6.44852, 2.35566, 'c'], ['cotonou', 'Cotonou', 6.36536, 2.41833, 'c'], ['porto-novo', 'Porto-Novo', 6.49646, 2.60359, 'c'],
  ['porto novo', 'Porto-Novo', 6.49646, 2.60359, 'c'], ['seme', 'Sèmè-Podji', 6.42352, 2.58457, 'c'], ['parakou', 'Parakou', 9.33716, 2.63031, 'c']
];
function zoneOf(p) {
  if (p && p.lat !== null && p.lat !== undefined && p.lat !== '' && p.lon !== null && p.lon !== undefined && p.lon !== '' && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)) && Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lon)) <= 180) {
    return { label: p.name || p.id, lat: Number(p.lat), lon: Number(p.lon), exact: true, name: p.name, id: p.id };
  }
  const c = String((p && p.city) || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (!c && !(p && p.country)) return { label: '', lat: null, lon: null, exact: false };
  const hits = ZONES.map(z => [c.indexOf(z[0]), z]).filter(h => h[0] >= 0);
  const q = hits.filter(h => h[1][4] === 'q').sort((a, b) => a[0] - b[0])[0];
  const pick = q || hits.sort((a, b) => a[0] - b[0])[0];
  if (!pick || (p.country && !/benin/.test(normW(p.country)))) return worldZone(p) || { label: p.city, lat: null, lon: null, exact: false };
  const z = pick[1]; return { label: z[1], lat: z[2], lon: z[3], exact: z[4] === 'q', name: p.name };
}
/* Partout sur la planète : prospect sans coordonnées placé au centre de sa ville (villes du monde) ou, à défaut, de son pays. */
const normW = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
let CITY_IX = null, cityLoad = null;
function loadCities() {
  if (window.NP_CITIES || cityLoad) return cityLoad || Promise.resolve();
  cityLoad = new Promise(res => { const sc = document.createElement('script'); sc.src = 'vendor/cities.js?v=29'; sc.onload = sc.onerror = () => { CITY_IX = null; res(); }; document.head.appendChild(sc); });
  return cityLoad.then(() => { globePins(); });
}
function cityIndex() {
  if (CITY_IX || !window.NP_CITIES) return CITY_IX;
  CITY_IX = new Map();
  NP_CITIES.split(';').forEach(r => { const [n, cc, ad, la, lo, pop] = r.split('|'); const k = normW(n); if (!CITY_IX.has(k)) CITY_IX.set(k, []); CITY_IX.get(k).push({ n, cc, ad, lat: +la, lon: +lo, pop: +pop }); });
  return CITY_IX;
}
const US_STATES = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' ');
function worldZone(p) {
  const CN = window.NP_COUNTRIES || [], raw = [p.city, p.country].filter(Boolean).join(', ');
  if (!raw.trim()) return null;
  const toks = raw.split(/[,;\/()-]+/).map(t => t.trim()).filter(Boolean), full = ' ' + normW(raw) + ' ';
  let cc = null, admin = null, best = 0;
  CN.forEach(c => c[6].split('|').forEach(n => { if (n.length > best && full.includes(' ' + n + ' ')) { best = n.length; cc = c; } }));
  toks.forEach(t => { if (/^[A-Z]{2}$/.test(t) && US_STATES.includes(t)) { admin = t; if (!cc) cc = CN.find(c => c[1] === 'US'); } });
  const ix = cityIndex();
  if (!ix && !window.NP_CITIES) loadCities();
  if (ix) {
    for (const t of toks) {
      const k = normW(t); if (!k || (cc && cc[6].split('|').includes(k))) continue;
      let list = (ix.get(k) || []).filter(x => (!cc || x.cc === cc[1]) && (!admin || x.ad === admin));
      if (list.length) { const c = list.sort((a, b) => b.pop - a.pop)[0]; const cn = (CN.find(x => x[1] === c.cc) || [])[5] || c.cc; return { label: c.n + (c.cc === 'US' && c.ad ? ', ' + c.ad : '') + ', ' + cn, lat: c.lat, lon: c.lon, exact: false, k: 14, name: p.name }; }
    }
  }
  if (cc) { const rad = Math.sqrt(Math.max(cc[4], 1e3) / Math.PI) / 6371; return { label: cc[5], lat: cc[2], lon: cc[3], exact: false, k: Math.max(1.2, Math.min(28, .5 / Math.sin(Math.min(rad, 1.3)))), name: p.name }; }
  return null;
}
function viewToday() {
  const now = new Date(), today = dayKey(now);
  const open = S.prospects.filter(p => !CLOSED.includes(p.status));
  const withNext = open.filter(p => p.nextAt);
  const lateAll = withNext.filter(p => new Date(p.nextAt) < now && p.nextType !== 'rdv').sort((a, b) => a.nextAt.localeCompare(b.nextAt));
  const todayCbAll = withNext.filter(p => p.nextType !== 'rdv' && dayKey(new Date(p.nextAt)) === today && new Date(p.nextAt) >= now).sort((a, b) => a.nextAt.localeCompare(b.nextAt));
  const soonAll = withNext.filter(p => p.nextType !== 'rdv' && dayKey(new Date(p.nextAt)) > today).sort((a, b) => a.nextAt.localeCompare(b.nextAt));
  const rdvsAll = S.prospects.filter(p => p.nextType === 'rdv' && p.nextAt && new Date(p.nextAt) >= new Date(now - 6 * 36e5)).sort((a, b) => a.nextAt.localeCompare(b.nextAt));
  const prio = { A: 0, B: 1, C: 2 };
  const fresh = S.prospects.filter(p => p.status === 'nouveau').sort((a, b) => (prio[a.priority] ?? 3) - (prio[b.priority] ?? 3) || a.num - b.num);
  const callsToday = S.calls.filter(c => c.at.slice(0, 10) === today && isCall(c)).length;
  const hot = S.prospects.filter(p => ['interesse', 'rdvev', 'qualifie', 'grille', 'rdv'].includes(p.status)).length;
  const h = now.getHours();
  const hello = (h < 12 ? 'Bonjour' : h < 18 ? 'Bon après-midi' : 'Bonsoir') + (S.userName ? ' ' + esc(S.userName) : '');
  if (!S.prospects.length) {
    return `<div class="card hero"><div class="sub">${hello}</div><div class="big">Aucun prospect pour l'instant</div>
      <div class="sub">Importe ta liste de prospects (fichier CSV ou JSON) pour commencer.</div>
      <div class="sec-actions" style="margin-top:14px">
        <button class="btn block primary" data-act="import">Importer un fichier CSV ou JSON</button>
        ${S.userName ? '' : '<button class="btn block" data-act="profile">Mettre mon prénom</button>'}
      </div></div>`;
  }
  // « À appeler aujourd'hui » : rappels dus d'abord, puis les nouveaux par priorité jusqu'à l'objectif du jour.
  const allDoms = S.domains.filter(d => S.prospects.some(p => p.domain === d));
  if (S.todayDomain !== 'Tous' && !allDoms.includes(S.todayDomain)) S.todayDomain = 'Tous';
  const inDom = p => S.todayDomain === 'Tous' || p.domain === S.todayDomain;
  const late = lateAll.filter(inDom), todayCb = todayCbAll.filter(inDom), soon = soonAll.filter(inDom), rdvs = rdvsAll.filter(inDom);
  const due = late; // rappels arrivés à échéance : ils reviennent dans la file
  const freshDom = fresh.filter(inDom);
  const goal = goalToday();
  const queue = [...due, ...freshDom];
  const props = S.prospects.filter(p => p.status === 'pasjoint' && p.suggestAt && p.sugOff !== p.suggestAt && new Date(p.suggestAt) <= now && inDom(p)).sort((a, b) => a.suggestAt.localeCompare(b.suggestAt));
  const left = Math.max(0, goal - callsToday);
  const pct = Math.min(100, Math.round(callsToday / goal * 100));
  const prev = S.lastQueue; S.lastQueue = queue.length;
  const noteBtn = p => `<button class="chip sm" data-log="${p.id}">✍ Noter le résultat</button>`;
  const sec = (title, arr, empty) => `<h2>${title}<span class="count">${arr.length}</span></h2>` +
    (arr.length ? `<div class="list">${arr.map((p, i) => prospectCard(p, '', i + 1)).join('')}</div>` : `<div class="empty">${empty}</div>`);
  const next = queue[0], nextPhone = next && (next.phones || [])[0];
  const SHOW = 25;
  return `<div class="card hero">
      <div class="sub">${hello} · ${now.toLocaleDateString(NPPrefs.loc(), { weekday: 'long', day: 'numeric', month: 'long' })}</div>
      <div class="q-head"><div class="q-count${prev != null && prev !== queue.length ? ' bump' : ''}"><b>${queue.length}</b><small>prospect${queue.length > 1 ? 's' : ''} à traiter</small></div>
        <div class="q-goal"><b>${callsToday} / ${goal}</b><small>${callsToday >= goal ? 'objectif atteint' : left + ' appel' + (left > 1 ? 's' : '') + ' restant' + (left > 1 ? 's' : '')} · ${pct} %</small></div></div>
      ${fireBar(pct, 'q')}
      <div class="goal-pick" role="group" aria-label="Objectif du jour"><span>Objectif du jour</span>${GOALS.map(g => `<button class="${g === goal ? 'on' : ''}" data-goal="${g}">${g}</button>`).join('')}</div>
      <div class="kpis">
        <div class="kpi"><b>${callsToday}</b><small>Appels du jour</small></div>
        <div class="kpi"><b style="color:var(--red)">${late.length}</b><small>Rappels dus</small></div>
        <div class="kpi"><b style="color:var(--violet)">${rdvs.length}</b><small>RDV</small></div>
        <div class="kpi"><b style="color:var(--teal)">${hot}</b><small>Chauds</small></div>
      </div>
    </div>
    ${allDoms.length > 1 ? `<div class="chips">${['Tous', ...allDoms].map(d => `<button class="chip sm ${S.todayDomain === d ? 'on' : ''}" data-tdom="${esc(d)}">${esc(d)}${d === 'Tous' ? '' : ' · ' + S.prospects.filter(p => p.domain === d).length}</button>`).join('')}</div>` : ''}
    ${next ? `<div class="card q-next">
        <div class="q-lbl">${due.includes(next) ? 'Rappel à faire' : 'Prochain prospect'}</div>
        <div class="q-who" data-lp="p" data-id="${next.id}"><div class="q-ava" data-ava="${next.id}" data-open="${next.id}" style="${avaStyle(next)}"><span>${esc(initials(next.name))}</span></div><div class="q-name" data-open="${next.id}">${esc(next.name)}</div></div>
        <div class="meta">${esc(next.domain)}${next.city ? ' · ' + esc(next.city) : ''}${next.nextAt && due.includes(next) ? ' · prévu ' + fmtWhen(next.nextAt) : ''}</div>
        ${next.lastSummary ? `<div class="last">${esc(next.lastSummary)}</div>` : ''}
        <div class="q-actions">
          ${nextPhone ? `<a class="q-call" href="${telHref(nextPhone)}" data-calling="${next.id}" data-phone="${esc(nextPhone)}">${NPPrefs.icon('phone')}<span>Appeler ${fmtPhone(nextPhone)}</span></a><a class="q-wa" href="${waHref(next.whatsapp || nextPhone)}" target="_blank" rel="noopener" data-calling="${next.id}" data-via="whatsapp" data-phone="${esc(next.whatsapp || nextPhone)}" aria-label="WhatsApp">${NPPrefs.icon('wa')}<span>WhatsApp</span></a>` : '<span class="meta">Aucun numéro</span>'}
          <button class="q-note" data-log="${next.id}">Noter le résultat</button>
        </div></div>` : `<div class="empty">${freshDom.length + due.length ? '' : 'File vide : tous tes prospects ont été traités. Les rappels reviendront ici à leur heure.'}</div>`}
    ${props.length ? `<h2>Relances proposées<span class="count">${props.length}</span></h2>
      <div class="list">${props.map((p, i) => prospectCard(p, `<button class="chip sm" data-act="sugoff" data-id="${p.id}">Retirer</button>`, i + 1)).join('')}</div>` : ''}
    ${queue.length > 1 ? `<h2>File d'appels<span class="count">${queue.length - 1}</span></h2>
      <div class="list">${queue.slice(1, SHOW + 1).map((p, i) => prospectCard(p, `${due.includes(p) ? '' : p.priority ? `<span class="badge b-nouveau">Priorité ${esc(p.priority)}</span>` : ''}${noteBtn(p)}`, i + 2)).join('')}</div>
      ${queue.length - 1 > SHOW ? `<button class="btn block ghost" style="margin-top:10px" data-goto="list" data-status="nouveau">Voir les ${queue.length - 1} prospects de la file</button>` : ''}` : ''}
    ${todayCb.length ? sec("Rappels plus tard aujourd'hui", todayCb, '') : ''}
    ${sec('Rendez-vous', rdvs, 'Aucun rendez-vous programmé.')}
    ${soon.length ? sec('Rappels des prochains jours', soon.slice(0, 10), '') : ''}`;
}

function inPeriod(at, key, from, to) {
  if (!at) return false;
  const d = at.slice(0, 10), today = dayKey(new Date());
  if (key === 'custom') return (!from || d >= from) && (!to || d <= to);
  const start = new Date(); start.setDate(start.getDate() - (+key) + 1);
  return d >= dayKey(start) && d <= today;
}
function statusMatch(st, f) {
  if (f === 'tous') return true;
  if (f === 'ouverts') return !CLOSED.includes(st);
  if (f.startsWith('g:')) return (STATUS[st] || STATUS.nouveau).g === f.slice(2);
  return st === f;
}
function filteredList() {
  const q = S.listQuery.trim().toLowerCase();
  const callDays = S.listPeriod === 'tout' || S.listPeriod === 'jamais' ? null :
    new Set(S.calls.filter(c => isCall(c) && inPeriod(c.at, S.listPeriod)).map(c => c.prospectId));
  let arr = S.prospects.filter(p =>
    (S.listDomain === 'Tous' || p.domain === S.listDomain) &&
    (S.listCity === 'Toutes' || (p.city || '—') === S.listCity) &&
    (S.listPrio === 'Toutes' || (p.priority || '—') === S.listPrio) &&
    statusMatch(p.status, S.listStatus) &&
    (S.listPeriod === 'tout' || (S.listPeriod === 'jamais' ? !S.calls.some(c => c.prospectId === p.id && isCall(c)) : callDays.has(p.id))) &&
    (!q || matchPhone(p, q) || [p.name, p.city, p.notes, p.lastSummary, String(p.num)].some(x => String(x || '').toLowerCase().includes(q))));
  const prio = { A: 0, B: 1, C: 2 };
  const sorts = {
    num: (a, b) => a.num - b.num,
    recent: (a, b) => (b.lastCallAt || '').localeCompare(a.lastCallAt || '') || a.num - b.num,
    old: (a, b) => (a.lastCallAt || '0').localeCompare(b.lastCallAt || '0') || a.num - b.num,
    next: (a, b) => (a.nextAt || '9999').localeCompare(b.nextAt || '9999'),
    prio: (a, b) => (prio[a.priority] ?? 3) - (prio[b.priority] ?? 3) || a.num - b.num,
    name: (a, b) => a.name.localeCompare(b.name, 'fr')
  };
  return arr.sort(sorts[S.listSort] || sorts.num);
}
function sel(id, label, cur, opts) {
  return `<label class="fsel"><span>${label}</span><select id="${id}">${opts.map(o => Array.isArray(o)
    ? `<option value="${esc(o[0])}" ${String(cur) === String(o[0]) ? 'selected' : ''}>${esc(o[1])}</option>`
    : `<optgroup label="${esc(o.group)}">${o.items.map(([v, l]) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</optgroup>`).join('')}</select></label>`;
}
const LIST_DEF = { listDomain: 'Tous', listStatus: 'tous', listCity: 'Toutes', listPrio: 'Toutes', listPeriod: 'tout', listQuery: '' };
const listActive = () => ['listDomain', 'listStatus', 'listCity', 'listPrio', 'listPeriod'].filter(k => S[k] !== LIST_DEF[k]).length + (S.listSort !== 'num' ? 1 : 0);
function viewList() {
  const arr = filteredList(), nf = listActive();
  return `<div class="list-bar"><div class="search"><span>🔎</span><input id="listQ" type="search" placeholder="Nom ou numéro" value="${esc(S.listQuery)}"></div>
      <button class="filt-btn${nf ? ' on' : ''}" data-act="listfilt" aria-label="Filtrer">${NPPrefs.icon('filter')}${nf ? `<b>${nf}</b>` : ''}</button></div>
    <div class="list">${arr.map((p, i) => prospectCard(p, '', i + 1)).join('') || '<div class="empty">Aucun prospect</div>'}</div>`;
}
// Un seul bouton : tous les filtres et le tri dans une feuille.
function openListFilters() {
  const uniq = f => [...new Set(S.prospects.map(f))].sort((a, b) => a.localeCompare(b, 'fr'));
  const doms = uniq(p => p.domain || 'Autre'), cities = uniq(p => p.city || '—'), prios = uniq(p => p.priority || '—');
  openSheet(`<div class="sh-title">Filtres</div><div class="filters filters-sheet">
      ${sel('lfDom', 'Domaine', S.listDomain, [['Tous', 'Tous'], ...doms.map(d => [d, d])])}
      ${sel('lfSt', 'Statut', S.listStatus, [['tous', 'Tous'], ['ouverts', 'En cours'],
        { group: 'Par couleur', items: Object.entries(GROUPS).map(([k, l]) => ['g:' + k, l]) },
        { group: 'Détail', items: Object.entries(STATUS).map(([k, v]) => [k, v.label]) }])}
      ${sel('lfCity', 'Ville', S.listCity, [['Toutes', 'Toutes'], ...cities.map(c => [c, c])])}
      ${sel('lfPrio', 'Priorité', S.listPrio, [['Toutes', 'Toutes'], ...prios.map(c => [c, c === '—' ? 'Sans' : c])])}
      ${sel('lfPer', 'Appelé', S.listPeriod, [['tout', 'Peu importe'], ['1', "Aujourd'hui"], ['7', '7 derniers jours'], ['30', '30 derniers jours'], ['jamais', 'Jamais appelé']])}
      ${sel('lfSort', 'Tri', S.listSort, [['num', 'N° de fiche'], ['recent', 'Dernier appel, récent'], ['old', 'Dernier appel, ancien'], ['next', 'Prochain rappel'], ['prio', 'Priorité'], ['name', 'Nom A→Z']])}
    </div>
    <button class="btn primary block" id="lfGo" style="margin-top:14px">Voir les résultats · ${filteredList().length}</button>
    <button class="btn ghost block" data-act="resetf">Effacer les filtres</button>`);
  const map = { lfDom: 'listDomain', lfSt: 'listStatus', lfCity: 'listCity', lfPrio: 'listPrio', lfPer: 'listPeriod', lfSort: 'listSort' };
  Object.entries(map).forEach(([id, k]) => { $('#' + id).onchange = e => { S[k] = e.target.value; saveFilters(); render(); $('#lfGo').textContent = 'Voir les résultats · ' + filteredList().length; }; });
  $('#lfGo').onclick = () => closeSheet();
}

function viewWho() {
  return `<div class="card who-box">
      <label for="whoQ">Numéro qui t'appelle</label>
      <input id="whoQ" class="who-input" inputmode="tel" autocomplete="off" placeholder="97 88 81 67" value="${esc(S.whoQuery)}">
      <div class="row" style="margin-top:10px">
        <button class="btn" data-act="paste">📋 Coller</button>
        <button class="btn" data-act="clearwho">Effacer</button>
      </div>
    </div>
    <div id="whoRes">${whoResults()}</div>`;
}
function whoResults() {
  const q = S.whoQuery;
  const qd = queryDigits(q);
  if (qd.length < 3) return `<div class="empty">Dès 3 chiffres, je te montre l'entreprise.</div>`;
  const hits = S.prospects.filter(p => matchPhone(p, q));
  if (!hits.length) {
    return `<div class="card" style="margin-top:14px"><div class="sh-title" style="font-size:17px">Numéro inconnu</div>
      <div class="note">Aucun prospect n'a ce numéro dans ta liste.</div>
      ${qd.length >= 8 ? `<button class="btn primary block" style="margin-top:12px" data-act="newfrom">Créer une fiche avec ce numéro</button>` : ''}</div>`;
  }
  return `<h2>${hits.length === 1 ? "C'est ce prospect" : hits.length + ' prospects possibles'}</h2><div class="list">` + hits.map(p => {
    const c = callsOf(p.id)[0];
    return `<div class="card match">
      <div style="display:flex;gap:12px;align-items:center"><div class="num">${rankOf(p)}</div>
        <div style="flex:1;min-width:0"><div class="sh-title" style="font-size:19px;margin:0">${esc(p.name)}</div>
        <div class="note">${esc(p.domain)}${p.city ? ' · ' + esc(p.city) : ''}</div></div></div>
      <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">${badge(p.status)} ${p.nextAt && !CLOSED.includes(p.status) ? nextLine(p) : ''}</div>
      ${c ? `<div class="last" style="margin-top:8px;color:#d3daea"><b>Dernier échange (${fmtWhen(c.at)}) :</b> ${esc(OUT[c.outcome]?.label || '')}${c.summary ? ' · ' + esc(c.summary) : ''}</div>`
          : `<div class="note" style="margin-top:8px">Jamais appelé.${p.problem ? ' Point à soulever : ' + esc(p.problem) : ''}</div>`}
      <div class="row" style="margin-top:12px">
        <button class="btn primary" data-log="${p.id}" data-channel="entrant">Noter cet appel</button>
        <button class="btn" data-open="${p.id}">Voir la fiche</button>
      </div></div>`;
  }).join('') + '</div>';
}

function statRange() {
  const k = S.statPeriod, today = new Date();
  if (k === 'custom') return { key: k, from: S.statFrom || dayKey(today), to: S.statTo || dayKey(today) };
  const f = new Date(); f.setDate(f.getDate() - (+k) + 1);
  return { key: k, from: dayKey(f), to: dayKey(today) };
}
// Indicateurs calculés depuis le journal réel. « Appels » compte des appels ; les autres comptent des prospects distincts.
const STAT_DEFS = [
  ['treated', 'Prospects traités', null], ['calls', 'Appels réalisés', null], ['reached', 'Contacts établis', null], ['qual', 'Prospects qualifiés', ['qualifie']], ['noanswer', 'Sans réponse', ['pasrepondu']],
  ['hot', 'Intéressés', ['interesse', 'grille']], ['rdvev', 'RDV éventuels', ['rdvev']], ['rdv', 'Rendez-vous pris', ['rdv']], ['refused', 'Refusés', ['pasinteresse', 'equipe']],
  ['client', 'Clients convertis', ['client']], ['paid', 'Clients payés', ['paye']]];
function periodStats(r) {
  const cs = S.calls.filter(c => isCall(c) && c.at.slice(0, 10) >= r.from && c.at.slice(0, 10) <= r.to);
  const ids = f => [...new Set(cs.filter(f).map(c => c.prospectId))];
  const out = { calls: cs.length, lists: {} };
  out.lists.calls = ids(() => true);
  out.lists.treated = out.lists.calls;
  out.lists.reached = ids(c => !['pasrepondu', 'invalide'].includes(c.outcome));
  // Un statut changé à la main compte aussi dans la période (ex. client marqué payé sans appel).
  const man = S.calls.filter(c => c.outcome === 'statut' && c.at.slice(0, 10) >= r.from && c.at.slice(0, 10) <= r.to);
  const mo = c => c.status === 'pasjoint' ? 'pasrepondu' : c.status;
  STAT_DEFS.forEach(([k, , oc]) => { if (oc) out.lists[k] = [...new Set([...cs.filter(c => oc.includes(c.outcome)), ...man.filter(c => oc.includes(mo(c)))].map(c => c.prospectId))]; });
  return out;
}
function rangeLabel(r) {
  const d = x => new Date(x + 'T12:00').toLocaleDateString(NPPrefs.loc(), { day: 'numeric', month: 'long' });
  return r.from === r.to ? d(r.from) : `du ${d(r.from)} au ${d(r.to)}`;
}
function viewStats() {
  if (!S.prospects.length) return '<div class="empty">Ton scoring apparaîtra après tes premiers appels.</div>';
  const total = S.prospects.length;
  const r = statRange(), st = periodStats(r);
  const days = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - 6 + i); return dayKey(d); });
  const perDay = days.map(d => S.calls.filter(c => isCall(c) && c.at.slice(0, 10) === d).length);
  const maxDay = Math.max(1, ...perDay);
  const grp = Object.entries(GROUPS).map(([g, l]) => [g, l, S.prospects.filter(p => (STATUS[p.status] || STATUS.nouveau).g === g).length]);
  const gcls = { traiter: 'gray', chaud: 'yellow', rdv: 'blue', converti: 'green', paye: 'violet', refuse: 'red' };
  const doms = [...new Set(S.prospects.map(p => p.domain))];
  return `<div class="chips">${[['1', "Aujourd'hui"], ['7', '7 jours'], ['30', '30 jours'], ['custom', 'Période…']].map(([k, l]) => `<button class="chip sm ${S.statPeriod === k ? 'on' : ''}" data-sp="${k}">${l}</button>`).join('')}</div>
    ${S.statPeriod === 'custom' ? `<div class="grid2" style="margin-bottom:10px"><label class="fsel"><span>Du</span><input type="date" id="spFrom" value="${r.from}"></label><label class="fsel"><span>Au</span><input type="date" id="spTo" value="${r.to}"></label></div>` : ''}
    <div class="set-title"><h1>Scoring</h1></div>
    ${isAdmin() ? `<div class="seg scope"><button class="${S.statScope !== 'team' ? 'on' : ''}" data-act="scope" data-v="me">Moi</button><button class="${S.statScope === 'team' ? 'on' : ''}" data-act="scope" data-v="team">Équipe</button></div>` : ''}
    ${isAdmin() && S.statScope === 'team' ? `<div id="teamScore"><div class="card"><div class="note">…</div></div></div>` : `<div class="card hero"><div class="sub">Mes résultats ${rangeLabel(r)}</div>
      <div class="kpis kpis4">${STAT_DEFS.map(([k, l]) => `<button class="kpi kbtn" data-stat="${k}"><b>${k === 'calls' ? st.calls : st.lists[k].length}</b><small>${l}</small></button>`).join('')}</div>
      </div>
    ${scoringMoney(r)}`}
    <div class="grid2" style="margin-top:12px">
      <button class="btn teal" data-act="report" data-days="1">Rapport du jour</button>
      <button class="btn teal" data-act="report" data-days="7">Rapport 7 jours</button>
    </div>
    <h2>Appels des 7 derniers jours</h2>
    <div class="card chart"><div class="bars">
      ${perDay.map((n, i) => `<div class="bcol ${i === 6 ? 'now' : ''}"><span>${n}</span><i style="height:${Math.round(n / maxDay * 100)}px"></i>
        <small>${new Date(days[i] + 'T12:00').toLocaleDateString(NPPrefs.loc(), { weekday: 'short' }).slice(0, 3)}</small></div>`).join('')}
    </div><div class="note" style="margin-top:8px">${perDay.reduce((a, n) => a + n, 0)} appels sur 7 jours · moyenne ${(perDay.reduce((a, n) => a + n, 0) / 7).toFixed(1).replace('.', ',')} par jour</div></div>
    ${bestHours()}
    <h2>Où en sont tes ${total} prospects</h2>
    <div class="card"><div class="donut-wrap"><div class="donut" style="background:conic-gradient(${(() => { let acc = 0; return grp.map(([g, , n]) => { const a0 = acc; acc += n / total * 100; return `var(--s-${gcls[g]}) ${a0}% ${acc}%`; }).join(','); })()})"><div><b>${total}</b><small>prospects</small></div></div>
      <div class="donut-legend">${grp.map(([g, l, n]) => `<span><i class="dot d-${gcls[g]}"></i>${n} ${l.split(' /')[0].toLowerCase()}</span>`).join('')}</div></div>
    ${grp.map(([g, l, n]) => `<button class="statrow rowbtn" data-goto="list" data-status="g:${g}"><span><i class="dot d-${gcls[g]}"></i>${l}</span><b>${n}</b></button><div class="bar"><i class="f-${gcls[g]}" style="width:${Math.round(n / total * 100)}%"></i></div>`).join('')}</div>
    <h2>Par domaine</h2>
    ${doms.map(d => {
      const ps = S.prospects.filter(p => p.domain === d);
      const cnt = g => ps.filter(p => (STATUS[p.status] || STATUS.nouveau).g === g).length;
      return `<div class="card" style="margin-bottom:10px"><div style="font-weight:700">${esc(d)}</div>
        <div class="grid3" style="margin-top:10px;text-align:center">
          <div><b style="font-size:18px">${ps.length}</b><div class="note">prospects</div></div>
          <div><b style="font-size:18px;color:var(--gold)">${cnt('chaud')}</b><div class="note">chauds</div></div>
          <div><b style="font-size:18px;color:var(--blue)">${cnt('rdv')}</b><div class="note">RDV</div></div>
        </div>
        <div class="statrow"><span>Clients convertis / payés</span><b style="color:var(--green)">${cnt('converti')} / ${cnt('paye')}</b></div>
        <div class="statrow"><span>Refusés</span><b>${cnt('refuse')}</b></div></div>`;
    }).join('')}`;
}
function openStatList(k) {
  const r = statRange(), st = periodStats(r);
  const def = STAT_DEFS.find(x => x[0] === k);
  const ps = st.lists[k].map(byId).filter(Boolean).sort((a, b) => (b.lastCallAt || '').localeCompare(a.lastCallAt || ''));
  const n = id => S.calls.filter(c => c.prospectId === id && isCall(c) && c.at.slice(0, 10) >= r.from && c.at.slice(0, 10) <= r.to).length;
  openSheet(`<div class="sh-title">${def[1]} · ${k === 'calls' ? st.calls : ps.length}</div><div class="sh-sub">${rangeLabel(r)}${k === 'calls' ? ` · ${ps.length} prospect${ps.length > 1 ? 's' : ''} appelé${ps.length > 1 ? 's' : ''}` : ''}</div>
    <div class="list" style="margin-top:12px">${ps.map((p, i) => prospectCard(p, k === 'calls' ? `<span class="note">${n(p.id)} appel${n(p.id) > 1 ? 's' : ''}</span>` : '')).join('') || '<div class="empty">Personne sur cette période.</div>'}</div>
    <button class="btn ghost block" style="margin-top:10px" data-close>Fermer</button>`);
}

/* ---------- Réglages : compte, apparence, confidentialité, profil ---------- */
function viewSettings() {
  const th = NPPrefs.theme(), lg = NPPrefs.lang(), I = NPPrefs.icon;
  const seg = (name, cur, opts) => `<div class="seg" role="radiogroup">${opts.map(([v, label, ic]) => `<button class="${cur === v ? 'on' : ''}" role="radio" aria-checked="${cur === v}" data-act="${name}" data-v="${v}">${ic ? I(ic) : ''}${label}</button>`).join('')}</div>`;
  return `<div class="set-title"><h1>Réglages</h1></div>
    ${window.NPSync ? NPSync.card() : ''}
    <h2>Apparence</h2>
    <div class="card set-card">
      <div class="set-block"><div class="set-lbl">${I('palette')}<b>Thème</b></div>${seg('settheme', th, [['dark', 'Sombre', 'moon'], ['light', 'Clair', 'sun'], ['auto', 'Auto', '']])}</div>
      <div class="set-block"><div class="set-lbl">${I('lang')}<b>Langue</b></div><div data-notr>${seg('setlang', lg, [['fr', 'Français', ''], ['en', 'English', '']])}</div></div>
    </div>
    ${isAdmin() ? teamCard() : ''}
    ${catalogCard()}
    ${waCard()}
    ${window.NPSync ? NPSync.notifs() : ''}
    ${window.NPSync ? NPSync.privacy() : ''}
    <h2>Mon profil</h2>
    <div class="card sec-actions">
      <div class="field" style="margin:0"><label for="profName">Mon prénom</label><input id="profName" value="${esc(S.userName)}" placeholder="Ex. Jean"></div>
      <div class="field" style="margin:0"><label for="profBoss">WhatsApp du responsable (pour les rapports)</label><input id="profBoss" type="tel" value="${S.bossPhone ? esc(fmtPhone(S.bossPhone)) : ''}" placeholder="01 97 00 00 00"></div>
      <button class="btn primary block" data-act="saveprofile">Enregistrer</button>
    </div>
    <div class="note" style="text-align:center;margin:22px 0 8px">Pulse Work · v31</div>`;
}
function viewData() {
  const lb = S.lastBackup ? fmtWhen(S.lastBackup) : 'jamais';
  return `
    <h2>Ajouter des prospects</h2>
    <div class="card sec-actions">
      <button class="btn block" data-act="import">Importer un fichier CSV ou JSON</button>
      <button class="btn block ghost" data-act="template">Télécharger le modèle CSV</button>
    </div>
    <h2>Afficher le nom quand ils appellent</h2>
    <div class="card">
      <div class="grid2" style="margin-top:12px">
        <div class="field" style="margin:0"><label>Domaine</label><select id="vcfDom"><option>Tous</option>${S.domains.filter(d => S.prospects.some(p => p.domain === d)).map(d => `<option>${esc(d)}</option>`).join('')}</select></div>
        <div class="field" style="margin:0"><label>Statut</label><select id="vcfSt"><option value="ouverts">En cours (hors perdus)</option><option value="tous">Tous</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></div>
      </div>
      <button class="btn teal block" style="margin-top:12px" data-act="vcf">Créer le fichier contacts</button>
    </div>
    <h2>Sauvegarde</h2>
    <div class="card sec-actions">
      <div class="note">Dernière sauvegarde : <b>${lb}</b></div>
      <button class="btn primary block" data-act="backup">Sauvegarde complète (.json)</button>
      <div class="grid2"><button class="btn" data-act="csvp">Prospects (.csv)</button><button class="btn" data-act="csvc">Journal d'appels (.csv)</button></div>
    </div>
    <h2>Domaines</h2>
    <div class="card"><div class="chips" style="flex-wrap:wrap">${S.domains.map(d => `<button type="button" class="chip sm" data-lp="dom" data-id="${esc(d)}">${esc(d)} · ${S.prospects.filter(p => p.domain === d).length}</button>`).join('')}</div>
      <button class="btn block" style="margin-top:10px" data-act="adddom">Ajouter un domaine</button></div>
    ${dupGroups().length ? `<div class="card"><button class="btn block" data-act="merge">Fusionner les doublons (${dupGroups().reduce((a, g) => a + g.length - 1, 0)})</button></div>` : ''}
    ${canWipe() ? `<h2>Zone sensible</h2>
    <div class="card"><button class="btn danger block" data-act="wipe">Tout effacer sur ce téléphone</button></div>` : ''}
    <div class="note" style="text-align:center;margin:18px 0">Pulse Work · v35 · ${S.prospects.length} prospects · ${S.calls.length} appels notés</div>`;
}

/* ---------- Liaisons ---------- */
function bindView() {
  const v = $('#view');
  const lq = $('#listQ', v);
  if (lq) lq.oninput = e => { S.listQuery = e.target.value; saveFilters(); const pos = e.target.selectionStart; render(); const n = $('#listQ'); n.focus(); n.setSelectionRange(pos, pos); };
  v.querySelectorAll('[data-goal]').forEach(b => b.onclick = async () => {
    const g = snapGoal(+b.dataset.goal); S.dailyGoal = g; S.goalHist = Object.assign({}, S.goalHist, { [dayKey(new Date())]: g });
    await saveMeta('goalHist', S.goalHist); await saveMeta('dailyGoal', g); render();
  });
  const fmap = { listSort: 'listSort', fDom: 'listDomain', fSt: 'listStatus', fCity: 'listCity', fPrio: 'listPrio', fPer: 'listPeriod' };
  Object.entries(fmap).forEach(([id, key]) => { const el = $('#' + id, v); if (el) el.onchange = e => { S[key] = e.target.value; saveFilters(); render(); }; });
  ['spFrom', 'spTo'].forEach(id => { const el = $('#' + id, v); if (el) el.onchange = e => { S[id === 'spFrom' ? 'statFrom' : 'statTo'] = e.target.value; render(); }; });
  if (S.tab === 'settings' && window.NPSync) NPSync.bindSettings();
  if ($('#teamScore', v)) loadTeamScore();
  if ($('#teamList', v)) loadTeam();
  const wq = $('#whoQ', v);
  if (wq) { wq.oninput = e => { S.whoQuery = e.target.value; $('#whoRes').innerHTML = whoResults(); }; if (!S.whoQuery) setTimeout(() => wq.focus(), 50); }
}
document.addEventListener('click', async e => {
  const callLink = e.target.closest('[data-calling]');
  if (callLink) {
    pendingCall = { id: callLink.dataset.calling, ch: callLink.dataset.via === 'whatsapp' ? 'whatsapp' : 'sortant', phone: normPhone(callLink.dataset.phone || ''), t: Date.now() };
    try { localStorage.setItem('np-call', JSON.stringify(pendingCall)); } catch (e) {}
    return;
  }
  const t = e.target.closest('[data-hw],[data-open],[data-log],[data-tdom],[data-dom],[data-st],[data-act],[data-goto],[data-close],[data-stat],[data-sp],[data-oc],[data-ch],[data-quick],[data-when],[data-delcall]');
  if (!t) return;
  const d = t.dataset;
  if (d.close !== undefined) { if (t.classList.contains('sheet-backdrop') && window.NPGlobe && NPGlobe.tapAt(e.clientX, e.clientY)) return; return closeSheet(); }
  if (d.hw) return homeOpen(d.hw);
  if (d.open) return openProspect(d.open);
  if (d.log) return openLog(d.log, d.channel);
  if (d.tdom) { S.todayDomain = d.tdom; return render(); }
  if (d.stat) return openStatList(d.stat);
  if (d.sp) { S.statPeriod = d.sp; return render(); }
  if (d.goto) {
    S.tab = d.goto;
    if (d.status) { LIST_KEYS.forEach(k => { if (k !== 'listSort') S[k] = { listDomain: 'Tous', listStatus: 'tous', listCity: 'Toutes', listPrio: 'Toutes', listPeriod: 'tout', listQuery: '' }[k]; }); S.listStatus = d.status; saveFilters(); }
    render(); return window.scrollTo(0, 0);
  }
  if (d.act) return actions[d.act] && actions[d.act](t);
});
document.querySelectorAll('.bottom button').forEach(b => b.onclick = () => { S.tab = b.dataset.tab; render(); window.scrollTo(0, 0); });
document.querySelectorAll('[data-ic]').forEach(el => el.insertAdjacentHTML('afterbegin', NPPrefs.icon(el.dataset.ic)));
$('#btnAdd').onclick = () => openEdit(null);
$('#btnSet').onclick = () => { S.tab = S.tab === 'settings' ? 'home' : 'settings'; render(); window.scrollTo(0, 0); };

const actions = {
  ...(window.NPSync ? NPSync.actions : {}),
  clientedit(t) { openClientEdit(t.dataset.id); },
  saleedit(t) { openSaleEdit(t.dataset.id, t.dataset.sale); },
  modedit(t) { openModEdit(t.dataset.id); },
  tarifs(t) { openTarifs(t.dataset.id, t.dataset.cat); },
  sell(t) { openSaleEdit(t.dataset.id, null, t.dataset.mod); },
  async sugoff(t) { const p = byId(t.dataset.id); if (!p) return; p.sugOff = p.suggestAt; p.updatedAt = localISO(new Date()); await put('prospects', p); render(); },
  merge() { mergeDups(); },
  scope(t) { S.statScope = t.dataset.v; render(); },
  teamadd() { openTeamAdd(); },
  teampass(t) { openTeamPass(t.dataset.id, t.dataset.email); },
  teaminvite(t) { teamInvite(t.dataset.id, t); },
  teamopen(t) { openMember(t.dataset.id); },
  teamout(t) { teamOut(t.dataset.id); },
  teamstate(t) { teamState(t.dataset.id); },
  teamname(t) { openTeamName(t.dataset.id); },
  teamsend(t) { sendTo = t.dataset.id; const fi = $('#fileInput'); fi.value = ''; fi.click(); },
  teamundo(t) { undoSend(t.dataset.id, t.dataset.lot, +t.dataset.n); },
  teamaccess(t) { teamAccess(t.dataset.id, t.dataset.v); },
  teamredo(t) { teamRedo(t.dataset.id); },
  trvoir() { NPFormation.voir(); },
  waedit(t) { openWaEdit(t.dataset.id); },
  geo: () => useGeo(true),
  import: () => { sendTo = null; const fi = $('#fileInput'); fi.value = ''; fi.click(); },
  addp: () => openEdit(null),
  template: () => download('modele-import-prospects.csv', TEMPLATE_CSV, 'text/csv;charset=utf-8'),
  async paste() { try { const t = await navigator.clipboard.readText(); S.whoQuery = t.trim(); render(); } catch (e) { toast('Appuie longuement dans la case et choisis « Coller ».'); } },
  clearwho() { S.whoQuery = ''; render(); },
  newfrom() { openEdit(null, { phones: [normPhone(S.whoQuery)] }); },
  vcf: () => exportVcf($('#vcfDom').value, $('#vcfSt').value),
  backup: exportBackup,
  csvp: exportProspectsCsv,
  csvc: exportCallsCsv,
  adddom() { openDomainSheet(); },
  wipe: wipeAll,
  resetf() { LIST_KEYS.forEach(k => { S[k] = k === 'listSort' ? 'num' : LIST_DEF[k]; }); saveFilters(); if (!$('#sheet').classList.contains('hidden')) closeSheet(); render(); },
  listfilt() { openListFilters(); },
  profile() { S.tab = 'settings'; render(); window.scrollTo(0, 0); $('#profName').focus(); },
  settheme(t) { NPPrefs.setTheme(t.dataset.v); render(); },
  setlang(t) { if (t.dataset.v !== NPPrefs.lang()) NPPrefs.setLang(t.dataset.v); },
  async saveprofile() {
    const raw = $('#profBoss').value.trim();
    const phone = raw ? extractPhones(raw)[0] : '';
    if (raw && !phone) { toast('Ce numéro WhatsApp ne semble pas complet'); return; }
    S.userName = $('#profName').value.trim(); S.bossPhone = phone;
    await saveMeta('userName', S.userName); await saveMeta('bossPhone', S.bossPhone);
    render(); toast('Profil enregistré ✓');
  },
  report: t => sendReport(+t.dataset.days)
};
function reportText(days) {
  const f = new Date(); f.setDate(f.getDate() - days + 1);
  const r = { from: dayKey(f), to: dayKey(new Date()) }, st = periodStats(r);
  return [`*Rapport Pulse Work*${S.userName ? ' · ' + S.userName : ''}`,
    days === 1 ? `Journée du ${rangeLabel(r)}` : `Semaine ${rangeLabel(r)}`, '',
    ...STAT_DEFS.map(([k, l]) => `${l} : ${k === 'calls' ? st.calls : st.lists[k].length}`), '',
    `Portefeuille : ${S.prospects.length} prospects, dont ${S.prospects.filter(p => p.status === 'nouveau').length} pas encore appelés`].join('\n');
}
function sendReport(days) {
  const base = S.bossPhone ? waHref(S.bossPhone) : 'https://wa.me/';
  window.open(base + '?text=' + encodeURIComponent(reportText(days)), '_blank', 'noopener');
}

/* ---------- Feuilles (sheets) ---------- */
function openSheet(html) { clearTimeout(sheetT); $('#sheet').classList.remove('closing'); S.openId = null; if (!(history.state && history.state.sheet)) history.pushState({ tab: S.tab, sheet: true }, '', '#' + S.tab); $('#sheetBody').innerHTML = html; const s = $('#sheet'); s.classList.remove('hidden'); s.setAttribute('aria-hidden', 'false'); $('.sheet-panel').scrollTop = 0; }
/* ---------- Globe : réagit au travail (onde à chaque appel, anneau aux paliers) ---------- */
const PIN_COLORS = { rdvev: '#e2c05c', qualifie: '#5fd3c8', nouveau: '#8b909a', pasjoint: '#8b909a', rappeler: '#8b909a', invalide: '#8b909a', interesse: '#62c792', grille: '#e2c05c', rdv: '#7aa2e8', client: '#62c792', paye: '#a98fe6', pasinteresse: '#e5747e', equipe: '#e5747e' };
function globeReact(p, before, after) {
  if (!window.NPGlobe) return;
  const z = zoneOf(p);
  if (z.lat != null) setTimeout(() => NPGlobe.pulse(z.lon, z.lat, PIN_COLORS[p.status] || '#7fe9ff'), 350);
  if (GOALS.some(g => before < g && after >= g)) setTimeout(() => NPGlobe.celebrate(), 900);
}
/* ---------- Globe : repères par zone ---------- */
function globePins() {
  if (!window.NPGlobe) return;
  const colors = PIN_COLORS;
  const pins = [];
  S.prospects.forEach(p => {
    const z = zoneOf(p); if (z.lat == null || z.lon == null) return;
    const status = STATUS[p.status] ? p.status : 'nouveau';
    pins.push({ label: p.id, name: p.name, zone: z.label, lat: z.lat, lon: z.lon, n: 1, color: colors[status] || colors.nouveau, status, exact: z.exact, domain: p.domain || '' });
  });
  NPGlobe.setPins(pins);
}
/* Point de départ de l'arc : la position du téléphone seulement après l'accord de l'utilisateur, sinon le centre de Cotonou. Jamais enregistrée. */
function geoOn() { try { return localStorage.getItem('np-geo') === '1'; } catch (e) { return false; } }
function useGeo(ask) {
  if (!navigator.geolocation) { if (ask) toast('Position indisponible sur cet appareil'); return; }
  navigator.geolocation.getCurrentPosition(pos => {
    try { localStorage.setItem('np-geo', '1'); } catch (e) {}
    if (window.NPGlobe) NPGlobe.setStart([pos.coords.longitude, pos.coords.latitude], 'Ma position');
    const b = document.querySelector('.geo-btn'); if (b) b.remove();
  }, () => { if (ask) toast('Position refusée : départ depuis le centre de Cotonou'); }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 });
}
function openGlobeGroup(ids) {
  const wanted = new Set(ids || []);
  const ps = S.prospects.filter(p => wanted.has(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  if (!ps.length) return;
  const approximate = ps.some(p => !zoneOf(p).exact);
  openSheet(`<div class="sh-title">${ps.length} prospect${ps.length > 1 ? 's' : ''} dans cette zone</div><div class="sh-sub">${approximate ? 'Certains repères utilisent le centre de la ville, pas l’adresse exacte.' : 'Positions géographiques enregistrées.'}</div><div class="list" style="margin-top:12px">${ps.map(p => prospectCard(p)).join('')}</div><button class="btn ghost block" style="margin-top:10px" data-close>Fermer</button>`);
  if (window.NPGlobe) NPGlobe.focus(zoneOf(ps[0]));
}
function openZone(label) {
  const ps = S.prospects.filter(p => zoneOf(p).label === label).sort((a, b) => a.name.localeCompare(b.name));
  const z = ps.length ? zoneOf(ps[0]) : null;
  openSheet(`<div class="sh-title">${esc(label)} · ${ps.length}</div><div class="sh-sub">${z && !z.exact ? 'Repère placé au centre de la commune' : 'Prospects de cette zone'}</div>
    <div class="list" style="margin-top:12px">${ps.map((p, i) => prospectCard(p, '', i + 1)).join('') || '<div class="empty">Personne dans cette zone.</div>'}</div>
    <button class="btn ghost block" style="margin-top:10px" data-close>Fermer</button>`);
  if (z && window.NPGlobe) NPGlobe.focus(z);
}
// Fermeture animée : la fiche glisse vers le bas ; « hidden » est posé tout de suite pour le reste du code.
let sheetT = 0;
function hideSheet() {
  const s = $('#sheet'), was = !s.classList.contains('hidden');
  s.classList.add('hidden'); s.setAttribute('aria-hidden', 'true'); S.openId = null; saveView(); if (window.NPGlobe) NPGlobe.home();
  clearTimeout(sheetT);
  const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!was || still) { s.classList.remove('closing'); $('#sheetBody').innerHTML = ''; return; }
  s.classList.add('closing');
  sheetT = setTimeout(() => { s.classList.remove('closing'); if (s.classList.contains('hidden')) $('#sheetBody').innerHTML = ''; }, 230);
}
function closeSheet() { hideSheet(); if (history.state && history.state.sheet) navBackStart(); }

/* ---------- Navigation : bouton Retour et reprise au même écran ---------- */
const TABS = ['home', 'today', 'list', 'who', 'stats', 'data', 'settings'];
let navBack = false, navWant = null, navTimer = null;
function saveView() { try { localStorage.setItem('np-view', JSON.stringify({ tab: S.tab, at: Date.now(), y: Math.round(window.scrollY), open: S.openId || null, tdom: S.todayDomain })); } catch (e) {} }
function navBackStart() { navBack = true; history.back(); clearTimeout(navTimer); navTimer = setTimeout(navBackEnd, 900); }
function navBackEnd() { if (!navBack) return; navBack = false; clearTimeout(navTimer); if (navWant && navWant !== location.hash) history.pushState({ tab: navWant.slice(1) }, '', navWant); navWant = null; }
function navSync() {
  const h = '#' + S.tab;
  if (navBack) navWant = h; else if (location.hash !== h) history.pushState({ tab: S.tab }, '', h);
  saveView();
}
window.addEventListener('popstate', () => {
  if (navBack) return navBackEnd();
  if (!$('#sheet').classList.contains('hidden')) hideSheet();
  const t = location.hash.slice(1);
  if (TABS.includes(t) && t !== S.tab) { S.tab = t; render(); window.scrollTo(0, 0); } else saveView();
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveView(); });
window.addEventListener('pagehide', saveView);

/* ---------- v28 : photos de la fiche (logo et photos publiques du site de l'entreprise, photos prises sur le téléphone) ---------- */
// Google interdit de garder ses photos Maps et les fait payer : on prend le site de l'entreprise, ou la photo de Kevin.
function siteOf(p) {
  const m = String((p && p.website) || '').trim().match(/^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,24})(\/[^\s()]*)?/i);
  return m ? 'https://' + m[1].toLowerCase() + (m[2] || '/') : '';
}
const siteName = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
const MEDIA_CACHE = 'np-media-v1', mediaMem = new Map(), mediaBusy = new Set();
const mediaKey = (u, k) => 'https://np-media.local/' + k + '/' + encodeURIComponent(u);
const mediaBad = () => { try { return JSON.parse(localStorage.getItem('np-media-bad') || '{}'); } catch (e) { return {}; } };
function markBad(key) {
  const b = mediaBad(); b[key] = Date.now(); const ks = Object.keys(b);
  if (ks.length > 400) ks.sort((x, y) => b[x] - b[y]).slice(0, ks.length - 400).forEach(k => delete b[k]);
  try { localStorage.setItem('np-media-bad', JSON.stringify(b)); } catch (e) {}
}
// Réduit l'image : logo 192 px, photo 640 px. Trop petite → écartée.
async function shrink(blob, kind, square, opt = {}) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.src = url; await img.decode();
    let w = img.naturalWidth, h = img.naturalHeight;
    if (kind === 'p' && (w < 360 || h < 220)) return null;
    if (kind === 'l' && w && w < 48) return null;
    if (!w || !h) w = h = 256;
    const max = opt.max || (kind === 'l' ? 192 : kind === 'a' ? 256 : 640);
    let sx = 0, sy = 0, sw = w, sh = h;
    if (square) { const m = Math.min(w, h); sx = (w - m) / 2; sy = (h - m) / 2; sw = sh = m; }
    const sc = Math.min(1, max / Math.max(sw, sh)), cw = Math.max(1, Math.round(sw * sc)), ch = Math.max(1, Math.round(sh * sc));
    const c = document.createElement('canvas'); c.width = cw; c.height = ch;
    c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
    const q = opt.q || (kind === 'l' ? .9 : kind === 'a' ? .8 : .7);
    let out = await new Promise(r => c.toBlob(r, 'image/webp', q));
    if (!out || out.type !== 'image/webp') out = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
    return out;
  } catch (e) { return null; } finally { URL.revokeObjectURL(url); }
}
// Image du site → petite copie gardée sur ce téléphone (hors ligne). Rien n'est envoyé au compte à part l'adresse.
async function mediaSrc(u, kind) {
  if (!u) return false;
  const key = mediaKey(u, kind);
  if (mediaMem.has(key)) return mediaMem.get(key);
  let blob = null;
  try { const c = await caches.open(MEDIA_CACHE); const r = await c.match(key); if (r) blob = await r.blob(); } catch (e) {}
  if (!blob) {
    const bad = mediaBad()[key]; if (bad && Date.now() - bad < 7 * 864e5) { mediaMem.set(key, false); return false; }
    if (!navigator.onLine || !window.NPSync || !NPSync.signedIn) return false;
    try { blob = await shrink(await NPSync.mediaImg(u), kind); }
    catch (e) { if (e.status) { markBad(key); mediaMem.set(key, false); } return false; }
    if (!blob) { markBad(key); mediaMem.set(key, false); return false; }
    try { const c = await caches.open(MEDIA_CACHE); await c.put(key, new Response(blob, { headers: { 'Content-Type': blob.type } })); } catch (e) {}
  }
  const o = URL.createObjectURL(blob); mediaMem.set(key, o); return o;
}
// Va lire le site (au plus une fois par mois et par fiche) et garde les adresses du logo et des photos dans la fiche.
async function refreshSite(p, force) {
  const site = siteOf(p);
  if (!site || mediaBusy.has(p.id) || !navigator.onLine || !window.NPSync || !NPSync.signedIn) return;
  const m = p.media;
  if (!force && m && m.src === site && Date.now() - (m.at || 0) < (m.ok ? 30 : 3) * 864e5) return;
  mediaBusy.add(p.id);
  try {
    let j; try { j = await NPSync.mediaSite(site); } catch (e) { if (!e.status) return; j = { ok: false }; }
    const cur = byId(p.id); if (!cur) return;
    const hide = cur.media && cur.media.src === site ? cur.media.hide || [] : [];
    const norm = x => x.replace(/^http:/, 'https:').replace(/-\d{2,4}x\d{2,4}(?=\.\w+)/, '').replace(/(\.\w{3,4})\.webp$/i, '$1');
    const seen = new Set(), photos = [];
    for (const x of j.photos || []) { const k = norm(x); if (!seen.has(k)) { seen.add(k); photos.push(x); } }
    cur.media = { src: site, at: Date.now(), ok: !!j.ok, logo: j.logo || '', photos: photos.slice(0, 6), hide };
    await put('prospects', cur);
    if (S.openId === cur.id) paintMedia(cur);
    hydrateAvas();
  } finally { mediaBusy.delete(p.id); }
}
async function mediaPrune() {
  try { const c = await caches.open(MEDIA_CACHE); const ks = await c.keys(); for (const k of ks.slice(0, Math.max(0, ks.length - 500))) await c.delete(k); } catch (e) {}
}
let siteQueue = [], siteRunning = false;
function queueSites(list) {
  list.forEach(p => { if (siteOf(p) && !siteQueue.includes(p.id)) siteQueue.push(p.id); });
  if (siteRunning) return; siteRunning = true;
  (async () => { while (siteQueue.length) { const p = byId(siteQueue.shift()); if (p) { try { await refreshSite(p); } catch (e) {} } } siteRunning = false; })();
}
// Initiales sur un dégradé aux couleurs de l'app (teinte tirée du nom).
function initials(name) { const w = String(name || '?').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/).filter(x => x && !/^(de|du|des|la|le|les|l'|d'|et)$/i.test(x)); return ((w[0] || '?')[0] + ((w[1] || '')[0] || '')).toUpperCase(); }
function hueOf(s) { let h = 0; for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return 175 + h % 105; }
const avaStyle = p => `--h:${hueOf(p.name)}`;
// Photos de la fiche : celles de Kevin d'abord, puis celles du site (moins celles qu'il a retirées).
const ownKeys = p => Object.keys(S.ph || {}).filter(k => k.startsWith('ph:' + p.id + ':')).sort((a, b) => (S.ph[a].at || 0) - (S.ph[b].at || 0));
function sitePhotos(p) { const m = p.media; return m && m.src === siteOf(p) ? (m.photos || []).filter(u => !(m.hide || []).includes(u)) : []; }
function siteLogo(p) { const m = p.media; return m && m.src === siteOf(p) && !(m.hide || []).includes(m.logo) ? m.logo || '' : ''; }
// Source de la photo de profil : la sienne, sinon le logo du site, sinon la 1re photo du site.
async function avaSrc(p) {
  if (p.pic) return { src: p.pic };
  const lg = siteLogo(p); if (lg) { const s = await mediaSrc(lg, 'l'); if (s) return { src: s, logo: true }; }
  const ph = sitePhotos(p)[0]; if (ph) { const s = await mediaSrc(ph, 'p'); if (s) return { src: s }; }
  return null;
}
let avaTimer = 0;
function hydrateAvas() {
  clearTimeout(avaTimer);
  avaTimer = setTimeout(() => {
    [...document.querySelectorAll('[data-ava]')].slice(0, 60).forEach(async el => {
      const p = byId(el.dataset.ava); if (!p || el.dataset.done === (p.pic ? 'pic' : siteLogo(p) + '|' + (sitePhotos(p)[0] || ''))) return;
      el.dataset.done = p.pic ? 'pic' : siteLogo(p) + '|' + (sitePhotos(p)[0] || '');
      const a = await avaSrc(p); if (!a || !el.isConnected) return;
      let im = el.querySelector('img.ava-img');
      if (!im) { im = document.createElement('img'); im.className = 'ava-img'; im.alt = ''; el.prepend(im); }
      im.src = a.src; im.classList.toggle('logo', !!a.logo); el.classList.add('has-img');
    });
  }, 60);
}
function mediaHead(p) {
  const own = ownKeys(p).length, site = sitePhotos(p).length, rk = rankOf(p);
  return `<div class="pc-cover ${own + site ? '' : 'empty'}" id="pcCover" style="${avaStyle(p)}">
      <div class="pc-strip" id="pcStrip">${ownKeys(p).map(k => `<button class="pc-ph" type="button" data-own="${esc(k)}"><img src="${S.ph[k].d}" alt=""></button>`).join('')}${sitePhotos(p).map(u => `<button class="pc-ph load" type="button" data-site="${esc(u)}"></button>`).join('')}</div>
      <button class="pc-add" type="button" id="pcAdd" aria-label="Ajouter une photo">${NPPrefs.icon('image')}<span>${NPPrefs.icon('plus')}</span></button>
    </div>
    <div class="pc-head">
      <div class="pc-ava" data-ava="${p.id}" style="${avaStyle(p)}"><span class="pc-ini">${esc(initials(p.name))}</span><i class="pc-rk">${rk}</i>
        <button class="pc-cam" type="button" id="pcCam" aria-label="Photo de profil">${NPPrefs.icon('camera')}</button></div>
      <div style="flex:1;min-width:0"><div class="sh-title">${esc(p.name)}</div><div class="sh-sub">${esc(p.domain)}${p.category ? ' · ' + esc(p.category) : ''}${p.city ? ' · ' + esc(p.city) : ''}</div>
        ${siteOf(p) ? `<a class="pc-site" href="${esc(siteOf(p))}" target="_blank" rel="noopener">${NPPrefs.icon('globeweb')}${esc(siteName(siteOf(p)))}</a>` : ''}</div></div>
    <input type="file" accept="image/*" id="pcFile" hidden>`;
}
// Remplit les vignettes du site (copies locales) ; une image qui ne vient pas est retirée sans bruit.
function paintMedia(p) {
  const cov = $('#pcCover'); if (!cov) return;
  const strip = $('#pcStrip');
  const want = sitePhotos(p);
  const have = [...strip.querySelectorAll('[data-site]')].map(b => b.dataset.site);
  want.filter(u => !have.includes(u)).forEach(u => { const b = document.createElement('button'); b.type = 'button'; b.className = 'pc-ph load'; b.dataset.site = u; strip.appendChild(b); });
  strip.querySelectorAll('[data-site]').forEach(async b => {
    if (b.dataset.on) return; b.dataset.on = '1';
    const src = await mediaSrc(b.dataset.site, 'p');
    if (!src) { b.remove(); cov.classList.toggle('empty', !strip.children.length); return; }
    b.innerHTML = '<img alt="">'; b.firstChild.src = src; b.classList.remove('load');
  });
  cov.classList.toggle('empty', !strip.children.length);
  const ava = $('.pc-head [data-ava]'); if (ava) { ava.dataset.done = ''; hydrateAvas(); }
}
// Photo prise ou choisie sur le téléphone : profil dans la fiche, photos du lieu à part (une ligne chacune, suit le compte).
const toData = b => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
async function ownPhoto(p, file, asAvatar) {
  const cur = byId(p.id); if (!cur) return;
  if (asAvatar) {
    const b = await shrink(file, 'a', true); if (!b) { toast('Image illisible'); return; }
    cur.pic = await toData(b); await put('prospects', cur);
  } else {
    if (ownKeys(cur).length >= 6) { toast('6 photos au plus'); return; }
    let d = '';
    for (const [max, q] of [[640, .68], [560, .62], [480, .58], [400, .55]]) { const b = await shrink(file, 'p', false, { max, q }); if (!b) { toast('Image trop petite ou illisible'); return; } d = await toData(b); if (d.length <= 56000) break; }
    if (d.length > 56000) { toast('Image trop lourde'); return; }
    const key = 'ph:' + cur.id + ':' + uid(), v = { d, at: Date.now() };
    await put('meta', { key, value: v }); (S.ph = S.ph || {})[key] = v;
  }
  openProspect(cur.id); render();
}
function bindMedia(p) {
  const file = $('#pcFile'); let asAva = false;
  $('#pcCam').onclick = e => { e.stopPropagation(); asAva = true; file.value = ''; file.click(); };
  $('#pcAdd').onclick = () => { asAva = false; file.value = ''; file.click(); };
  file.onchange = () => { const f = file.files && file.files[0]; if (f) ownPhoto(p, f, asAva); };
  $('#pcCover').onclick = e => { const b = e.target.closest('.pc-ph'); if (!b || b.classList.contains('load')) return; viewPhoto(p, b); };
  const av = $('.pc-head [data-ava]'); if (av) av.onclick = e => { if (e.target.closest('#pcCam')) return; const im = av.querySelector('img'); if (im) viewPhoto(p, null, im.src); };
  paintMedia(p); refreshSite(p);
}
function viewPhoto(p, btn, src) {
  const own = btn && btn.dataset.own ? btn.dataset.own : null, site = btn && btn.dataset.site;
  const isPic = !btn && !!(byId(p.id) || {}).pic;
  const home = site ? ((byId(p.id) || {}).media || {}).src || site : '';
  const box = document.createElement('div'); box.className = 'pv'; box.setAttribute('role', 'dialog');
  box.innerHTML = `<img alt="" src="${src || btn.querySelector('img').src}"><div class="pv-bar">
    ${home ? `<a class="chip sm" href="${esc(home)}" target="_blank" rel="noopener">${NPPrefs.icon('globeweb')}${esc(siteName(home))}</a>` : '<span></span>'}
    <span style="display:flex;gap:8px">${own || site || isPic ? `<button class="chip sm" type="button" data-pv="del" aria-label="Retirer">${NPPrefs.icon('trash')}</button>` : ''}${own ? `<button class="chip sm" type="button" data-pv="ava" aria-label="Photo de profil">${NPPrefs.icon('camera')}</button>` : ''}
    <button class="chip sm" type="button" data-pv="x" aria-label="Fermer">${NPPrefs.icon('close')}</button></span></div>`;
  document.body.appendChild(box);
  const close = () => box.remove();
  box.onclick = async e => {
    const a = e.target.closest('[data-pv]'); if (!a) { if (e.target === box) close(); return; }
    const cur = byId(p.id);
    if (a.dataset.pv === 'del' && cur) {
      if (isPic) { delete cur.pic; await put('prospects', cur); }
      else if (own) { await del('meta', own); delete S.ph[own]; }
      else if (site && cur.media) { cur.media.hide = [...(cur.media.hide || []), site]; await put('prospects', cur); }
      close(); openProspect(cur.id); render(); return;
    }
    if (a.dataset.pv === 'ava' && cur) {
      const b = await shrink(await (await fetch(S.ph[own].d)).blob(), 'a', true);
      if (b) { cur.pic = await toData(b); await put('prospects', cur); }
      close(); openProspect(cur.id); render(); return;
    }
    close();
  };
}

/* ---------- v29 : appui long (comme sur iPhone) : renommer, modifier, supprimer ---------- */
// Doigt : 450 ms sans bouger. Ordinateur : clic droit. Le défilement annule, la sélection de texte est coupée sur ces éléments.
var LP = { t: 0, x: 0, y: 0, el: null, until: 0, held: false, redo: false };
function lpCancel() { clearTimeout(LP.t); if (LP.el) LP.el.classList.remove('lp-press'); LP.el = null; if (LP.redo) { LP.redo = false; setTimeout(render, 0); } }
document.addEventListener('pointerdown', e => {
  if (e.button > 0 || document.querySelector('.lpm')) return;
  const el = e.target.closest('[data-lp]'); if (!el || e.target.closest('a[href],input,select,textarea')) return;
  lpCancel(); LP.el = el; LP.x = e.clientX; LP.y = e.clientY;
  el.classList.add('lp-press');
  LP.t = setTimeout(() => { const x = LP.el; lpCancel(); if (x) { LP.held = true; openLP(x); } }, 450);
}, { passive: true });
document.addEventListener('pointermove', e => { if (LP.el && Math.hypot(e.clientX - LP.x, e.clientY - LP.y) > 9) lpCancel(); }, { passive: true });
['pointerup', 'pointercancel', 'scroll'].forEach(n => document.addEventListener(n, () => { lpCancel(); if (n !== 'scroll' && LP.held) { LP.held = false; LP.until = Date.now() + 350; } }, { passive: true, capture: true }));
document.addEventListener('contextmenu', e => {
  const el = e.target.closest('[data-lp]'); if (!el) return;
  e.preventDefault(); lpCancel(); if (!document.querySelector('.lpm')) openLP(el);
});
// Le relâchement qui suit l'ouverture du menu ne doit pas ouvrir la fiche.
document.addEventListener('click', e => { if (Date.now() < LP.until) { e.preventDefault(); e.stopPropagation(); } }, true);

function lpItems(el) {
  const k = el.dataset.lp, id = el.dataset.id || el.dataset.open, I = NPPrefs.icon;
  if (k === 'p') {
    const p = byId(id); if (!p) return null; const ph = (p.phones || [])[0];
    return { title: p.name, items: [
      ['Ouvrir la fiche', 'eye', () => openProspect(p.id)],
      ph ? ['Appeler', 'phone', () => { location.href = telHref(ph); }] : null,
      ['Renommer', 'pen', () => askText('Renommer', p.name, async v => { const q = byId(p.id); if (!q) return; q.name = v; await saveP(q); render(); toast('Renommé ✓'); })],
      ['Modifier', 'edit', () => openEdit(p.id)],
      ['Supprimer', 'trash', () => askDel(`Supprimer « ${p.name} » ?`, callsOf(p.id).length ? `Avec ses ${callsOf(p.id).length} appel${callsOf(p.id).length > 1 ? 's' : ''}.` : '', () => { const q = byId(p.id); if (q) return delProspect(q); }), 'danger']] };
  }
  if (k === 'c') {
    const c = S.calls.find(x => x.id === id); if (!c) return null; const p = byId(c.prospectId);
    return { title: (OUT[c.outcome] || {}).label || 'Appel', sub: fmtWhen(c.at), items: [
      ['Modifier le résumé', 'edit', () => askText('Résumé', c.summary || '', async v => { const q = S.calls.find(x => x.id === c.id), pp = byId(c.prospectId); if (!q) return; q.summary = v; await put('calls', q); if (pp) { await recompute(pp); openProspect(pp.id); } render(); toast('Résumé modifié ✓'); }, true)],
      ['Supprimer', 'trash', () => askDel('Supprimer cet appel ?', '', async () => { await del('calls', c.id); S.calls = S.calls.filter(x => x.id !== c.id); const pp = byId(c.prospectId); if (pp) { await recompute(pp); openProspect(pp.id); } render(); toast('Appel supprimé'); }), 'danger']] };
  }
  if (k === 'sale') {
    const p = byId(el.dataset.id), s = p && (p.sales || []).find(x => x.id === el.dataset.sale); if (!s) return null;
    return { title: s.label, sub: money(saleSplit(s).amount), items: [
      ['Renommer', 'pen', () => askText('Renommer', s.label, async v => { const q = byId(p.id), x = q && (q.sales || []).find(y => y.id === s.id); if (!x) return; x.label = v; await saveP(q); openProspect(q.id); render(); toast('Renommé ✓'); })],
      ['Modifier', 'edit', () => openSaleEdit(p.id, s.id)],
      ['Supprimer', 'trash', () => askDel(`Supprimer la vente « ${s.label} » ?`, '', async () => { const q = byId(p.id); if (!q) return; q.sales = (q.sales || []).filter(x => x.id !== s.id); await saveP(q); openProspect(q.id); render(); toast('Vente supprimée'); }), 'danger']] };
  }
  if (k === 'dom') {
    const d = id, n = S.prospects.filter(p => p.domain === d).length;
    return { title: d, sub: n + ' fiche' + (n > 1 ? 's' : ''), items: [
      ['Renommer', 'pen', () => askText('Renommer le domaine', d, v => renameDomain(d, v))],
      ['Supprimer', 'trash', () => delDomain(d), 'danger']] };
  }
  if (k === 'md') {
    const m = catalog().find(x => x.id === id); if (!m) return null;
    const store = async list => { S.catalog = list; await saveMeta('catalog', list); render(); };
    return { title: m.name, sub: priceLabel(m), items: [
      ['Renommer', 'pen', () => askText('Renommer', m.name, async v => { await store(catalog().map(x => x.id === m.id ? Object.assign({}, x, { name: v }) : x)); toast('Renommé ✓'); })],
      ['Modifier', 'edit', () => openModEdit(m.id)],
      ['Supprimer', 'trash', () => askDel(`Retirer « ${m.name} » du catalogue ?`, 'Les ventes restent.', async () => { await store(catalog().filter(x => x.id !== m.id)); toast('Prestation retirée'); }), 'danger']] };
  }
  if (k === 'wa') {
    const t = waTpl()[id]; if (!t) return null;
    const store = async row => { const all = Object.assign({}, S.waTpl || {}); if (row) all[id] = row; else delete all[id]; S.waTpl = all; await saveMeta('waTpl', all); render(); };
    return { title: t.name, items: [
      ['Renommer', 'pen', () => askText('Renommer', t.name, async v => { await store(Object.assign({}, (S.waTpl || {})[id] || {}, { name: v, text: t.text })); toast('Renommé ✓'); })],
      ['Modifier', 'edit', () => openWaEdit(id)],
      t.off ? ['Remettre', 'plus', async () => { await store(Object.assign({}, (S.waTpl || {})[id] || {}, { off: false })); toast('Modèle remis ✓'); }]
        : ['Supprimer', 'trash', () => askDel(`Supprimer le modèle « ${t.name} » ?`, '', async () => { await store(Object.assign({}, (S.waTpl || {})[id] || {}, { off: true })); toast('Modèle supprimé'); }), 'danger']] };
  }
  if (k === 'mb') {
    const u = teamUsers.find(x => x.id === id); if (!u) return null;
    return { title: who(u), sub: u.email, items: [
      ['Ouvrir', 'eye', () => openMember(u.id)],
      ['Renommer', 'pen', () => openTeamName(u.id)],
      ['Déconnecter partout', 'logout', () => teamOut(u.id)],
      [u.disabled ? 'Réactiver' : 'Désactiver', 'lock', () => teamState(u.id)],
      ['Supprimer le compte', 'trash', () => askDel(`Supprimer le compte de ${who(u)} ?`, 'Avec ses fiches et ses appels.', async () => {
        try { await NPSync.admin.remove(u.id); teamUsers = teamUsers.filter(x => x.id !== u.id); closeSheet(); render(); toast('Compte supprimé'); } catch (e) { toast(e.code === 'net' ? 'Hors ligne' : e.message); }
      }, u.email), 'danger']] };
  }
  return null;
}
function openLP(el) {
  const m = lpItems(el); if (!m) return;
  LP.until = Date.now() + 300;
  try { navigator.vibrate && navigator.vibrate(12); } catch (e) {}
  const r = el.getBoundingClientRect(), vh = innerHeight, I = NPPrefs.icon;
  const box = document.createElement('div'); box.className = 'lpm';
  const ghost = el.cloneNode(true); ghost.removeAttribute('id'); ghost.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
  ghost.classList.remove('lp-press'); ghost.classList.add('lpm-ghost');
  const items = m.items.filter(Boolean);
  const menu = document.createElement('div'); menu.className = 'lpm-menu'; menu.setAttribute('role', 'menu');
  menu.innerHTML = `<div class="lpm-head"><b>${esc(m.title || '')}</b>${m.sub ? `<small>${esc(m.sub)}</small>` : ''}</div>` +
    items.map((it, i) => `<button type="button" role="menuitem" class="lpm-it ${it[3] || ''}" data-i="${i}"><span>${esc(it[0])}</span>${I(it[1])}</button>`).join('');
  box.append(ghost, menu); document.body.appendChild(box); document.body.classList.add('lpm-on');
  const gh = Math.min(r.height, vh * .34), mh = menu.offsetHeight, w = Math.min(r.width, innerWidth - 24);
  let top = Math.max(12, Math.min(r.top, vh - gh - mh - 24)), left = Math.max(12, Math.min(r.left, innerWidth - w - 12));
  Object.assign(ghost.style, { top: top + 'px', left: left + 'px', width: w + 'px', maxHeight: gh + 'px' });
  const below = top + gh + 10;
  Object.assign(menu.style, { top: below + 'px', left: Math.max(12, Math.min(left, innerWidth - menu.offsetWidth - 12)) + 'px', transformOrigin: (left + 20) + 'px top' });
  requestAnimationFrame(() => box.classList.add('in'));
  const close = () => { box.classList.remove('in'); box.classList.add('out'); document.body.classList.remove('lpm-on'); setTimeout(() => box.remove(), 180); };
  box.addEventListener('click', e => {
    e.stopPropagation(); const b = e.target.closest('.lpm-it');
    close(); if (b) setTimeout(() => items[+b.dataset.i][2](), 120);
  });
  box.addEventListener('contextmenu', e => { e.preventDefault(); close(); });
  const esc2 = e => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc2); } }; document.addEventListener('keydown', esc2);
  menu.querySelector('.lpm-it') && menu.querySelector('.lpm-it').focus({ preventScroll: true });
}
// Petite fenêtre pour renommer (ou écrire), sans phrase inutile.
function askText(title, val, done, long) {
  const box = document.createElement('div'); box.className = 'lpa';
  box.innerHTML = `<form class="lpa-card"><b>${esc(title)}</b>${long ? `<textarea rows="4" maxlength="2000">${esc(val)}</textarea>` : `<input value="${esc(val)}" maxlength="120" autocomplete="off">`}
    <div class="lpa-btns"><button type="button" class="lpa-no">Annuler</button><button type="submit" class="lpa-ok">OK</button></div></form>`;
  document.body.appendChild(box); requestAnimationFrame(() => box.classList.add('in'));
  const f = box.querySelector('input,textarea'); f.focus(); if (f.select && !long) f.select();
  const close = () => box.remove();
  box.querySelector('.lpa-no').onclick = close;
  box.onclick = e => { if (e.target === box) close(); };
  box.querySelector('form').onsubmit = async e => { e.preventDefault(); const v = f.value.trim(); if (!v && !long) return f.focus(); close(); if (v !== String(val).trim()) await done(v); };
}
// Confirmation façon iPhone. Pour un compte : retaper l'adresse.
function askDel(title, sub, done, typeWord) {
  const box = document.createElement('div'); box.className = 'lpa';
  box.innerHTML = `<form class="lpa-card"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}${typeWord ? `<input placeholder="${esc(typeWord)}" autocomplete="off" autocapitalize="off">` : ''}
    <div class="lpa-btns"><button type="button" class="lpa-no">Annuler</button><button type="submit" class="lpa-ok danger" ${typeWord ? 'disabled' : ''}>Supprimer</button></div></form>`;
  document.body.appendChild(box); requestAnimationFrame(() => box.classList.add('in'));
  const ok = box.querySelector('.lpa-ok'), inp = box.querySelector('input');
  if (inp) { inp.oninput = () => { ok.disabled = inp.value.trim().toLowerCase() !== typeWord.toLowerCase(); }; inp.focus(); } else ok.focus();
  const close = () => box.remove();
  box.querySelector('.lpa-no').onclick = close;
  box.onclick = e => { if (e.target === box) close(); };
  box.querySelector('form').onsubmit = async e => { e.preventDefault(); if (ok.disabled) return; close(); await done(); };
}
async function delProspect(p) {
  const calls = callsOf(p.id);
  await del('prospects', p.id); for (const c of calls) await del('calls', c.id);
  for (const k of ownKeys(p)) { await del('meta', k); delete S.ph[k]; }
  S.prospects = S.prospects.filter(x => x.id !== p.id); S.calls = S.calls.filter(c => c.prospectId !== p.id);
  if (!$('#sheet').classList.contains('hidden')) closeSheet(); render(); toast('Fiche supprimée');
}
// Domaines : renommer déplace les fiches ; un domaine supprimé ne revient pas par la synchro.
async function renameDomain(from, to) {
  if (S.domains.includes(to)) { if (from === to) return; }
  const list = S.prospects.filter(p => p.domain === from);
  for (const p of list) { p.domain = to; await put('prospects', p); }
  S.domains = [...new Set(S.domains.map(d => d === from ? to : d))];
  S.domainsGone = [...new Set([...(S.domainsGone || []).filter(d => d !== to), from])];
  await saveMeta('domainsGone', S.domainsGone); await saveDomains();
  ['todayDomain', 'listDomain'].forEach(k => { if (S[k] === from) S[k] = to; });
  render(); toast('Domaine renommé ✓');
}
function delDomain(d) {
  const list = S.prospects.filter(p => p.domain === d), others = S.domains.filter(x => x !== d);
  if (!list.length) return askDel(`Supprimer le domaine « ${d} » ?`, '', () => dropDomain(d));
  if (!others.length) return toast('Garde au moins un domaine');
  const box = document.createElement('div'); box.className = 'lpa';
  box.innerHTML = `<form class="lpa-card"><b>Supprimer « ${esc(d)} »</b><small>${list.length} fiche${list.length > 1 ? 's' : ''} → </small>
    <select>${others.map(x => `<option>${esc(x)}</option>`).join('')}</select>
    <div class="lpa-btns"><button type="button" class="lpa-no">Annuler</button><button type="submit" class="lpa-ok danger">Supprimer</button></div></form>`;
  document.body.appendChild(box); requestAnimationFrame(() => box.classList.add('in'));
  const close = () => box.remove();
  box.querySelector('.lpa-no').onclick = close; box.onclick = e => { if (e.target === box) close(); };
  box.querySelector('form').onsubmit = async e => { e.preventDefault(); const to = box.querySelector('select').value; close(); for (const p of list) { p.domain = to; await put('prospects', p); } await dropDomain(d); };
}
async function dropDomain(d) {
  S.domains = S.domains.filter(x => x !== d);
  S.domainsGone = [...new Set([...(S.domainsGone || []), d])];
  await saveMeta('domainsGone', S.domainsGone); await saveDomains();
  ['todayDomain', 'listDomain'].forEach(k => { if (S[k] === d) S[k] = 'Tous'; });
  render(); toast('Domaine supprimé');
}

let pendingCall = null;
function openProspect(id) {
  const p = byId(id); if (!p) return;
  setTimeout(() => { S.openId = id; saveView(); if (window.NPGlobe) NPGlobe.focus(Object.assign(zoneOf(p), { route: routeUrl(p.maps, p) || mapsUrl(p.maps, p) })); }, 0);
  const calls = callsOf(id);
  const info = [['Sous-catégorie', p.category], ['WhatsApp confirmé', p.whatsapp ? fmtPhone(p.whatsapp) : ''], ['Site web', siteOf(p) ? '' : p.website], ['Priorité', p.priority], ['Problème', p.problem], ['Service', p.service], ['Objectif', p.goal], ['E-mail', p.email]].filter(x => x[1]);
  openSheet(`
    ${mediaHead(p)}
    <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">${badge(p.status)} ${p.nextAt && !CLOSED.includes(p.status) ? nextLine(p) : ''}${p.rdvPlace && p.nextType === 'rdv' ? `<span class="note">· ${esc(p.rdvPlace)}</span>` : ''}${!zoneOf(p).exact ? '<span class="note">Repère approximatif · centre de la ville</span>' : ''}</div>
    ${(p.phones || []).map(n => `<div class="phone-line"><b>${fmtPhone(n)}</b><div class="acts">
      <a class="a-call" href="${telHref(n)}" data-calling="${p.id}" data-phone="${esc(n)}" aria-label="Appeler">${NPPrefs.icon('phone')}</a>
      <a class="a-wa" href="${waHref(n)}" target="_blank" rel="noopener" data-calling="${p.id}" data-via="whatsapp" data-phone="${esc(n)}" aria-label="WhatsApp">${NPPrefs.icon('wa')}</a></div></div>`).join('') || '<div class="note" style="margin-top:8px">Aucun numéro enregistré.</div>'}
    ${p.whatsapp && !(p.phones || []).some(n => phoneKey(n) === phoneKey(p.whatsapp)) ? `<div class="phone-line"><b>WhatsApp · ${fmtPhone(p.whatsapp)}</b><div class="acts"><a class="a-wa" href="${waHref(p.whatsapp)}" target="_blank" rel="noopener" data-calling="${p.id}" data-via="whatsapp" data-phone="${esc(p.whatsapp)}" aria-label="WhatsApp">${NPPrefs.icon('wa')}</a></div></div>` : ''}
    ${waNum(p) ? `<div class="wa-tpl">${WA_KEYS.filter(k => !waTpl()[k].off).map(k => `<a class="chip sm" href="${waHref(waNum(p))}?text=${encodeURIComponent(waText(k, p))}" target="_blank" rel="noopener" data-calling="${p.id}" data-via="whatsapp" data-phone="${esc(waNum(p))}">${NPPrefs.icon('wa')}${esc(waTpl()[k].name)}</a>`).join('')}</div>` : ''}
    <div class="row2" style="margin-top:12px"><button class="btn primary" style="padding:16px" data-log="${p.id}">✍ Noter un appel</button><button class="btn" style="padding:16px" data-act="tarifs" data-id="${p.id}">Tarifs</button></div>
    <div class="grid2" style="margin-top:8px">
      <button class="btn" id="btnVcf1">👤 Ajouter aux contacts</button>
      <button class="btn" id="btnEdit">✎ Modifier</button></div>
    ${clientCard(p)}
    ${p.notes ? `<div class="card" style="margin-top:12px;padding:12px"><div class="note" style="font-weight:700;margin-bottom:4px">Notes</div><div style="white-space:pre-wrap;font-size:14px">${esc(p.notes)}</div></div>` : ''}
    ${info.length ? `<dl class="kv">${info.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
    ${p.intro ? `<details class="more"><summary>Message d'introduction prévu</summary><div style="margin-top:8px;font-size:14px;white-space:pre-wrap">${esc(p.intro)}</div></details>` : ''}
    ${(() => { const z = zoneOf(p); return z.label ? `<div class="zone-line"><i></i><span>Zone : ${esc(z.label)}${z.lat == null ? ' (non placée sur le globe)' : z.exact ? '' : ' (approximatif)'}</span>${z.lat != null && !geoOn() ? '<button class="geo-btn" type="button" data-act="geo">Partir de ma position</button>' : ''}</div>` : ''; })()}
    ${mapsUrl(p.maps, p) ? `<div class="row2" style="margin-top:10px"><a class="btn ghost" href="${esc(mapsUrl(p.maps, p))}" target="_blank" rel="noopener">Voir sur Google Maps</a>${routeUrl(p.maps, p) ? `<a class="btn ghost" href="${esc(routeUrl(p.maps, p))}" target="_blank" rel="noopener">Itinéraire</a>` : ''}</div>` : ''}
    <div class="field"><label for="manSt">Changer le statut à la main</label><div class="row">
      <select id="manSt">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === p.status ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
      <button class="btn" id="btnManSt">Appliquer</button></div></div>
    ${statusTrail(p) }
    <h2>Historique<span class="count">${calls.length}</span></h2>
    ${calls.length ? `<div class="timeline">${calls.map(c => `<div class="tl" data-lp="c" data-id="${c.id}"><div class="when">${fmtWhen(c.at)} · ${CH_LABEL[c.channel] || ''}${c.phone ? ' · ' + fmtPhone(c.phone) : ''}</div>
      <div class="what">${c.outcome === 'statut' ? 'Statut changé à la main : ' + esc(STATUS[c.status]?.label || '') : esc(OUT[c.outcome]?.label || c.outcome)}${c.nextAt ? ` <span class="note">→ ${['rdv', 'qualifie'].includes(c.outcome) ? 'RDV' : 'rappel'} ${fmtWhen(c.nextAt)}</span>` : ''}</div>
      ${c.summary ? `<div class="sum">${esc(c.summary)}</div>` : ''}
      <button class="chip sm" style="margin-top:6px" data-delcall="${c.id}">Supprimer</button></div>`).join('')}</div>` : '<div class="empty">Aucun appel noté pour l\'instant.</div>'}
    <button class="btn danger block" style="margin-top:16px" id="btnDelP">Supprimer cette fiche</button>
    <button class="btn ghost block" style="margin-top:6px" data-close>Fermer</button>`);
  bindMedia(p);
  $('#btnVcf1').onclick = () => { const txt = vcard([p]); shareFile(`contact-${slug(p.name)}.vcf`, txt, 'text/vcard'); };
  $('#btnEdit').onclick = () => openEdit(p.id);
  $('#btnManSt').onclick = async () => {
    const to = $('#manSt').value; if (to === p.status) { toast('Le statut est déjà celui-là'); return; }
    const keep = to === 'rdv' && p.nextType === 'rdv' ? p.nextAt : null;
    const c = { id: uid(), prospectId: p.id, at: localISO(new Date()), channel: 'manuel', phone: '', outcome: 'statut', status: to, summary: '', nextAt: keep, place: keep ? p.rdvPlace || '' : '' };
    await put('calls', c); S.calls.push(c); await recompute(p); openProspect(p.id); render(); toast('Statut mis à jour ✓');
  };
  $('#btnDelP').onclick = () => askDel(`Supprimer « ${p.name} » ?`, calls.length ? `Avec ses ${calls.length} appel${calls.length > 1 ? 's' : ''}.` : '', () => delProspect(p));
  document.querySelectorAll('[data-delcall]').forEach(b => b.onclick = async ev => {
    ev.stopPropagation();
    if (!await NPPrefs.ask('Supprimer cet appel du journal ?')) return;
    await del('calls', b.dataset.delcall); S.calls = S.calls.filter(c => c.id !== b.dataset.delcall);
    await recompute(p); openProspect(p.id); render();
  });
}
// Au retour d'un appel lancé depuis la fiche, le formulaire s'ouvre tout seul.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && pendingCall && Date.now() - pendingCall.t > 3000) {
    const pc = pendingCall; pendingCall = null; try { localStorage.removeItem('np-call'); } catch (e) {}
    openLog(pc.id, pc.ch || 'sortant', pc.phone, true);
  }
});

// Suite des statuts de la fiche, tirée du journal (chaque changement avec sa date).
function statusTrail(p) {
  const steps = []; let cur = 'nouveau';
  [...callsOf(p.id)].reverse().forEach(c => { const o = OUT[c.outcome]; const to = c.outcome === 'statut' ? c.status : o && o.status; if (to && to !== cur) { steps.push([c.at, to]); cur = to; } });
  if (!steps.length) return '';
  return `<div class="trail">${steps.map(([at, st]) => `<span>${badge(st)}<small>${fmtWhen(at)}</small></span>`).join('<i>›</i>')}</div>`;
}
/* Au retour d'un appel (quick) : un appui sur le résultat enregistre ; pour un rappel, un appui sur l'heure. */
function openLog(id, channel = 'sortant', phone, quick = false) {
  const p = byId(id); if (!p) return;
  setTimeout(() => { S.openId = id; saveView(); }, 0);
  const st = { outcome: null, channel, phone: phone || (p.phones || [])[0] || '' };
  openSheet(`
    <div class="sh-title">${quick ? 'Résultat de l\'appel' : 'Noter l\'appel'}</div>
    <div class="sh-sub">${esc(p.name)}</div>
    ${quick ? `<div class="field"><textarea id="logSumQ" class="sum-q" rows="1" placeholder="Résumé (facultatif)"></textarea></div>` : ''}
    <button class="chip sm" style="margin-top:8px" data-act="tarifs" data-id="${p.id}">Tarifs</button>
    <div class="chips" style="margin-top:12px">${Object.entries(CHANNELS).map(([k, l]) => `<button class="chip ${k === st.channel ? 'on' : ''}" data-ch="${k}">${l}</button>`).join('')}</div>
    ${(p.phones || []).length > 1 ? `<div class="field"><label>Numéro utilisé</label><select id="logPhone">${p.phones.map(n => `<option value="${n}" ${n === st.phone ? 'selected' : ''}>${fmtPhone(n)}</option>`).join('')}</select></div>` : ''}
    <div class="field"><label>Résultat de l'appel</label>
      <div class="outcomes">${OUTCOMES.map(o => `<button class="oc" data-oc="${o.k}">${o.label}<small>${o.sub}</small></button>`).join('')}</div></div>
    <div id="whenBox"></div>
    <div class="field"><label>Résumé de l'appel</label>
      <textarea id="logSum" placeholder="Ce qu'il a dit, à qui tu as parlé, ce qu'il attend…"></textarea>
      <div class="quick">${QUICK_NOTES.map(q => `<button class="chip sm" data-quick="${esc(q)}">+ ${esc(q)}</button>`).join('')}</div></div>
    <button class="btn primary block" style="margin-top:16px;padding:16px" id="btnSaveLog">Enregistrer</button>
    <button class="btn ghost block" style="margin-top:6px" data-close>Annuler</button>`);
  const panel = $('#sheetBody');
  panel.onclick = e => {
    const b = e.target.closest('[data-oc],[data-ch],[data-quick],[data-when]'); if (!b) return;
    e.stopPropagation();
    if (b.dataset.ch) { st.channel = b.dataset.ch; panel.querySelectorAll('[data-ch]').forEach(x => x.classList.toggle('on', x === b)); }
    if (b.dataset.oc) {
      st.outcome = b.dataset.oc; panel.querySelectorAll('[data-oc]').forEach(x => x.classList.toggle('on', x === b)); renderWhen(st.outcome);
      const nd = OUT[st.outcome].needs; if (quick && !['callback', 'rdv', 'rdvopt'].includes(nd)) return save();
    }
    if (b.dataset.quick) { const ta = $('#logSum'); ta.value = (ta.value.trim() ? ta.value.trim() + '. ' : '') + b.dataset.quick; ta.focus(); }
    if (b.dataset.when) { $('#logWhen').value = quickWhen(b.dataset.when); panel.querySelectorAll('[data-when]').forEach(x => x.classList.toggle('on', x === b)); if (quick && OUT[st.outcome].needs === 'callback') return save(); }
  };
  let saving = false;
  async function save() {
    if (saving) return;
    if (!st.outcome) { toast("Choisis d'abord le résultat de l'appel"); return; }
    const o = OUT[st.outcome];
    let when = $('#logWhen') ? $('#logWhen').value : '';
    if ((o.needs === 'callback' || o.needs === 'rdv') && !when) { toast(o.needs === 'rdv' ? 'Indique la date du rendez-vous' : 'Indique quand rappeler'); return; }
    saving = true;
    const sum = [$('#logSumQ') ? $('#logSumQ').value.trim() : '', $('#logSum').value.trim()].filter(Boolean).join('. ');
    const call = { id: uid(), prospectId: p.id, at: localISO(new Date()), channel: st.channel, phone: $('#logPhone') ? $('#logPhone').value : st.phone,
      outcome: st.outcome, summary: sum, nextAt: when || null, place: $('#logPlace') ? $('#logPlace').value.trim() : '' };
    /* Sans réponse : relance automatique le lendemain à une autre heure ; au 3e essai la fiche sort de la file */
    let msg = 'Appel enregistré ✓';
    if (st.outcome === 'pasrepondu' && !when) {
      const tries = missStreak(p.id) + 1;
      if (tries < MAX_TRIES) { call.suggestAt = proposeAt(p.id); msg = 'Sans réponse · relance proposée ' + fmtWhen(call.suggestAt); }
      else msg = 'Sans réponse · ' + MAX_TRIES + ' essais';
    } else if (OUT[st.outcome].status && OUT[st.outcome].status !== 'nouveau') msg = 'Rangé dans « ' + (STATUS[OUT[st.outcome].status] || {}).label + ' »';
    const before = S.calls.filter(c => c.at.slice(0, 10) === call.at.slice(0, 10) && isCall(c)).length;
    await put('calls', call); S.calls.push(call);
    await recompute(p);
    closeSheet(); render(); toast(msg);
    globeReact(p, before, before + (isCall(call) ? 1 : 0));
  }
  $('#btnSaveLog').onclick = save;
}
const MAX_TRIES = 3;
/* Nombre de « pas répondu » à la suite (depuis le dernier vrai contact) */
function missStreak(id) {
  let n = 0;
  for (const c of callsOf(id)) { if (c.outcome === 'note') continue; if (c.outcome === 'pasrepondu') n++; else break; }
  return n;
}
/* Relance proposée (jamais lancée seule) : quelques heures plus tard si la journée le permet, sinon le créneau de demain */
function proposeAt(id) {
  const d = new Date(Date.now() + 3 * 36e5);
  if (d.getHours() >= 9 && d.getHours() < 19 && dayKey(d) === dayKey(new Date())) { d.setMinutes(0, 0, 0); return localISO(d); }
  return retryAt(id);
}
/* Créneau de relance : demain (lundi si dimanche), à une heure pas encore essayée, la meilleure selon le journal */
const RETRY_SLOTS = [9, 11, 14, 16, 18];
function retryAt(id) {
  const miss = callsOf(id).filter(c => c.outcome === 'pasrepondu').slice(0, 4);
  const tried = new Set([...miss.map(c => +c.at.slice(11, 13)), ...miss.filter(c => c.nextAt).map(c => +c.nextAt.slice(11, 13))]);
  tried.add(new Date().getHours());
  const rate = hourRates();
  const ok = RETRY_SLOTS.filter(h => ![...tried].some(t => Math.abs(t - h) <= 1));
  const pool = ok.length ? ok : RETRY_SLOTS;
  const score = h => { const r = rate[h]; return r && r.n >= 5 ? r.ok / r.n : -1; };
  const h = pool.slice().sort((a, b) => score(b) - score(a) || pool.indexOf(a) - pool.indexOf(b))[0];
  const d = new Date(); d.setDate(d.getDate() + 1); if (d.getDay() === 0) d.setDate(d.getDate() + 1); d.setHours(h, 0, 0, 0);
  return localISO(d);
}
/* Taux de décroché par heure, tiré du journal (appels sortants) */
const REACHED = ['rappeler', 'interesse', 'rdvev', 'qualifie', 'grille', 'rdv', 'pasinteresse', 'equipe', 'client', 'paye'];
function hourRates(days) {
  const from = days ? Date.now() - days * 864e5 : 0, r = {};
  S.calls.forEach(c => {
    if (c.channel === 'entrant' || !isCall(c) || c.outcome === 'invalide') return;
    if (from && new Date(c.at).getTime() < from) return;
    const h = +c.at.slice(11, 13); const x = r[h] || (r[h] = { n: 0, ok: 0 }); x.n++; if (REACHED.includes(c.outcome)) x.ok++;
  });
  return r;
}
function renderWhen(k) {
  const o = OUT[k], box = $('#whenBox');
  if (!o.needs) { box.innerHTML = ''; return; }
  const rdv = o.needs === 'rdv' || o.needs === 'rdvopt';
  const opt = o.needs === 'opt';
  box.innerHTML = `<div class="field"><label>${o.needs === 'rdvopt' ? 'Date du rendez-vous (facultatif)' : rdv ? 'Date et heure du rendez-vous' : opt ? 'Prochaine relance (facultatif)' : 'Quand rappeler'}</label>
    <input type="datetime-local" id="logWhen">
    <div class="quick">${(rdv ? [['tomorrow10', 'Demain 10 h'], ['fri10', 'Vendredi 10 h'], ['mon10', 'Lundi 10 h']] :
      [['1h', 'Dans 1 h'], ['tonight', 'Ce soir 18 h'], ['tomorrow9', 'Demain 9 h'], ['tomorrow15', 'Demain 15 h'], ['3d', 'Dans 3 jours'], ['mon10', 'Lundi 10 h']])
      .map(([k2, l]) => `<button class="chip sm" data-when="${k2}">${l}</button>`).join('')}</div></div>
    ${rdv ? `<div class="field"><label>Lieu du rendez-vous</label><input id="logPlace" placeholder="Bureau, quartier, appel vidéo…"></div>` : ''}`;
}
function quickWhen(k) {
  const d = new Date(); d.setSeconds(0, 0);
  const at = (days, h, m = 0) => { const x = new Date(); x.setDate(x.getDate() + days); x.setHours(h, m, 0, 0); return x; };
  const nextDow = (dow, h) => { const x = new Date(); let add = (dow - x.getDay() + 7) % 7; if (add === 0) add = 7; x.setDate(x.getDate() + add); x.setHours(h, 0, 0, 0); return x; };
  const map = { '1h': new Date(d.getTime() + 36e5), tonight: at(d.getHours() >= 18 ? 1 : 0, 18), tomorrow9: at(1, 9), tomorrow15: at(1, 15), tomorrow10: at(1, 10), '3d': at(3, 10), mon10: nextDow(1, 10), fri10: nextDow(5, 10) };
  return localISO(map[k]);
}
// Le statut et le prochain rappel sont recalculés depuis le journal : supprimer un appel remet la fiche d'aplomb.
async function recompute(p) {
  Object.assign(p, derive(p), { updatedAt: localISO(new Date()) });
  await put('prospects', p);
}
function derive(p) {
  const calls = callsOf(p.id);
  let status = 'nouveau', nextAt = null, nextType = null, place = '';
  for (const c of [...calls].reverse()) {
    const o = OUT[c.outcome]; if (!o) continue;
    const cst = c.outcome === 'statut' ? c.status : o.status;
    if (cst) status = cst;
    if (cst || c.nextAt) {
      nextAt = c.nextAt || null; nextType = c.nextAt ? ((['rdv', 'qualifie'].includes(c.outcome) || ['rdv', 'qualifie'].includes(cst)) ? 'rdv' : 'rappel') : null; place = c.place || '';
    }
  }
  if (CLOSED.includes(status) && nextType !== 'rdv') { nextAt = null; nextType = null; }
  const last = calls[0];
  return { status, nextAt, nextType, rdvPlace: place, lastCallAt: last ? last.at : null, misses: status === 'pasjoint' ? missStreak(p.id) : 0, suggestAt: (() => { const l = calls.find(c => c.outcome !== 'note'); return l && l.outcome === 'pasrepondu' && l.suggestAt ? l.suggestAt : null; })(),
    lastSummary: last ? (OUT[last.outcome]?.label || '') + (last.summary ? ' · ' + last.summary : '') : '' };
}

function openEdit(id, preset = {}) {
  const p = id ? byId(id) : { name: '', domain: S.listDomain !== 'Tous' ? S.listDomain : S.domains[0], phones: [], city: '', website: '', priority: '', notes: '', problem: '', service: '', email: '', ...preset };
  openSheet(`<div class="sh-title">${id ? 'Modifier la fiche' : 'Nouveau prospect'}</div>
    
    <div class="field"><label>Nom de l'entreprise *</label><input id="fName" value="${esc(p.name)}"></div>
    <div class="field"><label>Sous-catégorie / spécialité</label><input id="fCategory" value="${esc(p.category || '')}" placeholder="Ex. Installation de chambres froides"></div>
    <div class="field"><label>WhatsApp confirmé (facultatif)</label><input id="fWhatsApp" type="tel" value="${p.whatsapp ? esc(fmtPhone(p.whatsapp)) : ''}" placeholder="Numéro WhatsApp vérifié"></div>
    <div class="field"><label>Domaine</label><select id="fDom">${S.domains.map(d => `<option ${d === p.domain ? 'selected' : ''}>${esc(d)}</option>`).join('')}<option value="__new">+ Nouveau domaine…</option></select></div>
    <div class="field"><label>Téléphone(s) — un par ligne</label><textarea id="fPh" style="min-height:70px" inputmode="tel">${(p.phones || []).map(fmtPhone).join('\n')}</textarea></div>
    <div class="grid2"><div class="field"><label>Ville / quartier</label><input id="fCity" value="${esc(p.city)}"></div>
      <div class="field"><label>Priorité</label><select id="fPrio">${['', 'A', 'B', 'C'].map(x => `<option ${x === p.priority ? 'selected' : ''} value="${x}">${x || '—'}</option>`).join('')}</select></div></div>
    <div class="field"><label>Site web (ou « aucun »)</label><input id="fWeb" value="${esc(p.website)}"></div>
    <div class="field"><label>E-mail</label><input id="fMail" type="email" value="${esc(p.email || '')}"></div>
    <div class="field"><label>Problème repéré</label><textarea id="fProb" style="min-height:60px">${esc(p.problem)}</textarea></div>
    <div class="field"><label>Notes</label><textarea id="fNotes">${esc(p.notes)}</textarea></div>
    <button class="btn primary block" style="margin-top:16px" id="btnSaveP">Enregistrer</button>
    <button class="btn ghost block" style="margin-top:6px" data-close>Annuler</button>`);
  $('#fDom').onchange = e => { if (e.target.value === '__new') { const n = prompt('Nom du nouveau domaine'); if (n && n.trim()) { ensureDomain(n.trim()); e.target.insertAdjacentHTML('afterbegin', `<option selected>${esc(n.trim())}</option>`); } else e.target.value = S.domains[0]; } };
  $('#btnSaveP').onclick = async () => {
    const name = $('#fName').value.trim(); if (!name) { toast("Le nom de l'entreprise est obligatoire"); return; }
    const phones = extractPhones($('#fPh').value);
    const whatsapp = extractPhones($('#fWhatsApp').value)[0] || '';
    const dup = phones.length && S.prospects.find(x => x.id !== id && (x.phones || []).some(n => phones.some(m => phoneKey(m) === phoneKey(n))));
    if (dup) { toast(`Ce numéro est déjà sur la fiche « ${dup.name} »`); closeSheet(); openProspect(dup.id); return; }
    const obj = id ? p : { id: uid(), num: await nextNum(), status: 'nouveau', createdAt: localISO(new Date()), intro: '', goal: '', service: '', maps: '' };
    Object.assign(obj, { name, domain: $('#fDom').value, category: $('#fCategory').value.trim(), whatsapp, phones, city: $('#fCity').value.trim(), priority: $('#fPrio').value, website: $('#fWeb').value.trim(),
      email: $('#fMail').value.trim(), problem: $('#fProb').value.trim(), notes: $('#fNotes').value.trim(), updatedAt: localISO(new Date()) });
    ensureDomain(obj.domain);
    await put('prospects', obj); if (!id) S.prospects.push(obj);
    closeSheet(); render(); toast(id ? 'Fiche mise à jour' : 'Fiche créée');
    if (!id) openProspect(obj.id);
  };
}
function openDomainSheet() {
  openSheet(`<div class="sh-title">Nouveau domaine</div><div class="field"><label>Nom</label><input id="dName" placeholder="Ex. Cliniques, Hôtels…"></div>
    <button class="btn primary block" style="margin-top:14px" id="btnDom">Ajouter</button><button class="btn ghost block" style="margin-top:6px" data-close>Annuler</button>`);
  $('#btnDom').onclick = () => { const n = $('#dName').value.trim(); if (!n) return; ensureDomain(n); closeSheet(); render(); toast('Domaine ajouté'); };
}

/* ---------- Import ---------- */
const TEMPLATE_CSV = '\uFEFF' + [
  'numero;nom;domaine;sous_categorie;telephone;whatsapp_confirme;ville;site_web;priorite;probleme;service;message;objectif;notes;email;lien_maps',
  '1;Agence Exemple Immo;Immobilier;Agence immobilière;01 97 00 00 00 / 01 66 00 00 00;;Cotonou (Fidjrossè);aucun;A;Pas de site sur la fiche Google;Site vitrine + bouton WhatsApp;Bonjour, je suis Kevin de Numérika Market…;Obtenir un rendez-vous;Appeler le matin;contact@exemple.bj;',
  '2;Salle Exemple;Salles d\'événements;Location de salle;+229 01 51 00 00 00;;Calavi;exemple.com (lent);B;Site lent sur mobile;Refonte;;;;;'
].join('\r\n') + '\r\n';
const HEADER_MAP = {
  numero: 'num', n: 'num', no: 'num', num: 'num', fiche: 'num',
  nom: 'name', entreprise: 'name', nomentreprise: 'name', societe: 'name', name: 'name', nomdelentreprise: 'name',
  domaine: 'domain', secteur: 'domain', domain: 'domain',
  categorie: 'category', category: 'category', souscategorie: 'category', soussecteur: 'category', specialite: 'category', activiteprecise: 'category',
  telephone: 'phones', telephones: 'phones', telephoneouwhatsapp: 'phones', telephoneprincipal: 'phones', numeroprincipal: 'phones', telephone1: 'phones', mobile: 'phones', portable: 'phones', tel: 'phones', numerodetelephone: 'phones', phone: 'phones', contact: 'phones',
  whatsapp: 'whatsapp', numerowhatsapp: 'whatsapp', whatsappconfirme: 'whatsapp', numerowhatsappconfirme: 'whatsapp',
  pays: 'country', country: 'country', ville: 'city', paysetville: 'city', quartier: 'city', adresse: 'city', localisation: 'city',
  siteweb: 'website', site: 'website', website: 'website',
  priorite: 'priority', probleme: 'problem', problemeidentifie: 'problem',
  service: 'service', serviceaproposer: 'service', message: 'intro', messagedintroduction: 'intro',
  objectif: 'goal', objectifdelappel: 'goal', notes: 'notes', note: 'notes', averifier: 'check',
  email: 'email', mail: 'email', lienmaps: 'maps', fichegooglemaps: 'maps', maps: 'maps', googlemaps: 'maps',
  latitude: 'lat', lat: 'lat', longitude: 'lon', lng: 'lon', lon: 'lon',
  telephones_note: 'phoneNote', notetelephone: 'phoneNote'
};
const keyNorm = k => String(k).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
function parseCSV(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/)[0];
  const delim = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ((first.match(/\t/g) || []).length > 1 ? '\t' : ',');
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter(r => r.some(x => x.trim())).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
function mapCoordsFromUrl(value) {
  const s = String(value || '');
  const patterns = [/@(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/, /!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/, /[?&](?:q|query)=(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/i];
  for (const re of patterns) { const m = s.match(re); if (m) { const lat = Number(m[1]), lon = Number(m[2]); if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon }; } }
  return null;
}
function mapRow(r) {
  const o = {};
  for (const [k, v] of Object.entries(r)) {
    const t = HEADER_MAP[keyNorm(k)] || HEADER_MAP[k]; if (!t) continue;
    const val = Array.isArray(v) ? v.join(' / ') : String(v ?? '').trim();
    if (!val) continue;
    if (t === 'notes' || t === 'check') o.notes = (o.notes ? o.notes + '\n' : '') + (t === 'check' ? 'À vérifier : ' : '') + val;
    else if (t === 'phoneNote') o.notes = (o.notes ? o.notes + '\n' : '') + 'Téléphone : ' + val;
    else o[t] = val;
  }
  if (o.num) o.num = parseInt(o.num, 10) || null;
  if (o.lat !== undefined) o.lat = Number(String(o.lat).replace(',', '.'));
  if (o.lon !== undefined) o.lon = Number(String(o.lon).replace(',', '.'));
  if (!Number.isFinite(o.lat) || !Number.isFinite(o.lon) || Math.abs(o.lat) > 90 || Math.abs(o.lon) > 180) { delete o.lat; delete o.lon; }
  if ((o.lat === undefined || o.lon === undefined) && o.maps) { const coords = mapCoordsFromUrl(o.maps); if (coords) { o.lat = coords.lat; o.lon = coords.lon; } }
  o.phones = extractPhones(o.phones || '');
  o.whatsapp = extractPhones(o.whatsapp || '')[0] || '';
  if (o.city) o.city = o.city.replace(/^B[ée]nin,\s*/i, '');
  return o;
}
$('#fileInput').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  const text = await file.text();
  try { await (sendTo ? prepSend(sendTo, text, file.name) : handleImportText(text, file.name)); } catch (err) { toast('Fichier illisible : ' + err.message); }
};
// Fichier JSON ou CSV → lignes prêtes ; « backup » si c'est une sauvegarde complète.
function readProspects(text) {
  let rows, defDomain = '';
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const j = JSON.parse(trimmed);
    if (j.format === 'numerika-backup') return { backup: j };
    rows = Array.isArray(j) ? j : (j.prospects || []);
    defDomain = j.domaine || j.domain || '';
  } else rows = parseCSV(text);
  return { defDomain, mapped: rows.map(r => {
    if (r && Array.isArray(r.telephones)) r = { ...r, telephone: r.telephones.join(' / ') };
    return mapRow(r);
  }).filter(r => r.name || r.phones.length) };
}
async function handleImportText(text, name) {
  const { backup, mapped, defDomain } = readProspects(text);
  if (backup) return restoreBackup(backup);
  if (!mapped.length) { toast('Aucune ligne exploitable dans ce fichier'); return; }
  const noDom = mapped.filter(r => !r.domain).length;
  const existing = mapped.filter(r => findDup(r, r.domain || defDomain)).length;
  const elsewhere = mapped.filter(r => !findDup(r, r.domain || defDomain) && r.phones.length && findDup(r, '')).length;
  openSheet(`<div class="sh-title">Importer ${mapped.length} prospect${mapped.length > 1 ? 's' : ''}</div>
    <div class="sh-sub">${esc(name)}</div>
    <dl class="kv"><dt>Lignes lues</dt><dd>${mapped.length}</dd><dt>Avec numéro</dt><dd>${mapped.filter(r => r.phones.length).length}</dd>
      <dt>Déjà connus</dt><dd>${existing} (fiches actualisées, historique conservé)</dd>${elsewhere ? `<dt>Même numéro dans un autre domaine</dt><dd>${elsewhere} (fiches séparées, chaque domaine garde la sienne)</dd>` : ''}<dt>Sans domaine</dt><dd>${noDom}</dd></dl>
    ${noDom ? `<div class="field"><label>Domaine pour les lignes qui n'en ont pas</label>
      <input id="impDom" list="domList" value="${esc(defDomain || (S.listDomain !== 'Tous' ? S.listDomain : ''))}" placeholder="Ex. Immobilier">
      <datalist id="domList">${S.domains.map(d => `<option value="${esc(d)}">`).join('')}</datalist></div>` : ''}
    <div class="note" style="margin-top:10px">Aperçu : ${mapped.slice(0, 3).map(r => esc(r.name || fmtPhone(r.phones[0]))).join(' · ')}${mapped.length > 3 ? '…' : ''}</div>
    <button class="btn primary block" style="margin-top:16px" id="btnImp">Importer</button>
    <button class="btn ghost block" style="margin-top:6px" data-close>Annuler</button>`);
  $('#btnImp').onclick = async () => {
    const dom = $('#impDom') ? $('#impDom').value.trim() : '';
    if (noDom && !dom) { toast('Indique un domaine'); return; }
    let added = 0, merged = 0;
    for (const r of mapped) {
      r.domain = r.domain || dom;
      ensureDomain(r.domain);
      const dup = findDup(r);
      if (dup) {
        if (r.name) dup.name = r.name;
        for (const k of ['category', 'city', 'country', 'website', 'priority', 'problem', 'service', 'intro', 'goal', 'email', 'maps', 'whatsapp', 'lat', 'lon']) if (r[k] && r[k] !== '—' && r[k] !== 'N/A') dup[k] = r[k];
        // Le fichier importé est la source la plus récente pour les numéros ; les journaux d'appels gardent leurs anciens numéros.
        if (r.phones.length) dup.phones = [...new Set(r.phones)];
        if (r.notes && !(dup.notes || '').includes(r.notes)) dup.notes = (dup.notes ? dup.notes + '\n' : '') + r.notes;
        dup.updatedAt = localISO(new Date());
        await put('prospects', dup); merged++;
      } else {
        const p = { id: uid(), num: await nextNum(r.num), name: r.name || 'Sans nom', domain: r.domain, category: r.category || '', whatsapp: r.whatsapp || '', phones: r.phones, city: r.city || '', country: r.country || '', website: r.website || '',
          priority: (r.priority || '').toUpperCase().slice(0, 1), problem: r.problem || '', service: r.service || '', intro: r.intro || '', goal: r.goal || '',
          notes: r.notes || '', email: r.email || '', maps: r.maps || '', lat: r.lat, lon: r.lon, status: 'nouveau', createdAt: localISO(new Date()), updatedAt: localISO(new Date()) };
        await put('prospects', p); S.prospects.push(p); added++;
      }
    }
    await saveDomains();
    const doms = [...new Set(mapped.map(r => r.domain))];
    LIST_KEYS.forEach(k => { if (k !== 'listSort') S[k] = { listDomain: 'Tous', listStatus: 'tous', listCity: 'Toutes', listPrio: 'Toutes', listPeriod: 'tout', listQuery: '' }[k]; });
    S.listDomain = doms.length === 1 ? doms[0] : 'Tous'; saveFilters();
    closeSheet(); S.tab = 'list'; render();
    toast(`${added} ajouté${added > 1 ? 's' : ''}, ${merged} fusionné${merged > 1 ? 's' : ''}`);
    queueSites(S.prospects.filter(x => siteOf(x) && !x.media));
  };
}
// Doublon = même numéro (ou même nom sans numéro) DANS LE MÊME DOMAINE : un contact ne passe jamais d'un domaine à l'autre.
function findDup(r, dom = r.domain) {
  const same = S.prospects.filter(p => !dom || p.domain === dom);
  if (!r.phones.length) return same.find(p => r.name && p.name.toLowerCase() === r.name.toLowerCase());
  const keys = r.phones.map(phoneKey);
  return same.find(p => (p.phones || []).some(n => keys.includes(phoneKey(n))));
}
async function restoreBackup(j) {
  const n = (j.prospects || []).length, c = (j.calls || []).length;
  if (!await NPPrefs.ask(`Restaurer la sauvegarde du ${j.exportedAt ? fmtWhen(j.exportedAt) : '?'} (${n} prospects, ${c} appels) ? Les fiches de même identifiant seront remplacées, les autres sont gardées.`)) return;
  await putMany('prospects', j.prospects || []); await putMany('calls', j.calls || []);
  if (j.domains) { j.domains.forEach(d => { if (!S.domains.includes(d)) S.domains.push(d); }); await saveDomains(); }
  await loadAll();
  S.seq = Math.max(S.seq, ...S.prospects.map(p => p.num || 0), 0); await saveMeta('seq', S.seq);
  render(); toast('Sauvegarde restaurée');
}

/* ---------- Exports ---------- */
const slug = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40);
const vEsc = s => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
function contactName(p) { return `Prospect - ${p.name.replace(/\s*\(fiche[^)]*\)/i, '').trim()}`; }
function vcard(list) {
  return list.filter(p => (p.phones || []).length).map(p => {
    const fn = contactName(p);
    return ['BEGIN:VCARD', 'VERSION:3.0', `N:${vEsc(fn)};;;;`, `FN:${vEsc(fn)}`, `ORG:${vEsc(p.name)}`,
      ...p.phones.map(n => `TEL;TYPE=WORK,VOICE:${vcfTel(n)}`),
      ...(p.email ? [`EMAIL;TYPE=WORK:${vEsc(p.email)}`] : []),
      `CATEGORIES:Prospects Pulse Work,${vEsc(p.domain)}`,
      `NOTE:${vEsc(`${p.domain}${p.city ? ' · ' + p.city : ''} · ajouté depuis Pulse Work`)}`,
      'END:VCARD'].join('\r\n');
  }).join('\r\n') + '\r\n';
}
async function exportVcf(dom, st) {
  const list = S.prospects.filter(p => (dom === 'Tous' || p.domain === dom) && (st === 'tous' || (st === 'ouverts' ? !['pasinteresse', 'invalide'].includes(p.status) : p.status === st)));
  const withPh = list.filter(p => (p.phones || []).length);
  if (!withPh.length) { toast('Aucun prospect avec numéro pour ce filtre'); return; }
  await shareFile(`prospects-${slug(dom)}-${stamp()}.vcf`, vcard(withPh), 'text/vcard');
  toast(`${withPh.length} contacts dans le fichier`);
}
async function exportBackup() {
  const data = { format: 'numerika-backup', version: 1, exportedAt: localISO(new Date()), domains: S.domains, prospects: S.prospects, calls: S.calls };
  download(`sauvegarde-prospects-${stamp()}.json`, JSON.stringify(data, null, 1), 'application/json');
  S.lastBackup = data.exportedAt; await saveMeta('lastBackup', S.lastBackup); render(); toast('Sauvegarde téléchargée');
}
const csvCell = v => { const s = String(v ?? ''); return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const toCSV = rows => '\uFEFF' + rows.map(r => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
function exportProspectsCsv() {
  const rows = [['numero', 'nom', 'domaine', 'sous_categorie', 'telephone', 'whatsapp_confirme', 'ville', 'site_web', 'priorite', 'statut', 'prochaine_action', 'date_prochaine_action', 'dernier_appel', 'resume_dernier_appel', 'nb_appels', 'probleme', 'service', 'notes', 'email', 'lien_maps']];
  for (const p of [...S.prospects].sort((a, b) => a.num - b.num)) rows.push([p.num, p.name, p.domain, p.category, (p.phones || []).map(fmtPhone).join(' / '), p.whatsapp ? fmtPhone(p.whatsapp) : '', p.city, p.website, p.priority,
    STATUS[p.status]?.label, p.nextType === 'rdv' ? 'Rendez-vous' : p.nextAt ? 'Rappel' : '', (p.nextAt || '').replace('T', ' '), (p.lastCallAt || '').replace('T', ' '), p.lastSummary, callsOf(p.id).length, p.problem, p.service, p.notes, p.email, p.maps]);
  download(`prospects-${stamp()}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
}
function exportCallsCsv() {
  const rows = [['date', 'numero_fiche', 'entreprise', 'domaine', 'telephone', 'canal', 'resultat', 'resume', 'prochaine_date', 'lieu']];
  for (const c of [...S.calls].sort((a, b) => a.at.localeCompare(b.at))) {
    const p = byId(c.prospectId) || {};
    rows.push([c.at.replace('T', ' '), p.num, p.name, p.domain, c.phone ? fmtPhone(c.phone) : '', CH_LABEL[c.channel], c.outcome === 'statut' ? 'Statut : ' + (STATUS[c.status]?.label || '') : OUT[c.outcome]?.label, c.summary, (c.nextAt || '').replace('T', ' '), c.place]);
  }
  download(`journal-appels-${stamp()}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
}
// v34 : « Tout effacer » supprime aussi le compte en ligne ; un commercial connecté ne le voit plus.
const canWipe = () => isAdmin() || !(window.NPSync && NPSync.signedIn);
async function wipeAll() {
  if (!canWipe()) return;
  const all = window.NPSync && NPSync.signedIn;
  if (!await NPPrefs.ask(all ? 'Effacer TOUS les prospects et tous les appels, sur ce téléphone ET sur ton compte (donc sur tous tes appareils) ?' : 'Effacer TOUS les prospects et tous les appels de ce téléphone ?')) return;
  if (!await NPPrefs.ask('Dernière confirmation : as-tu fait une sauvegarde ? Cette action est définitive.')) return;
  // Suppression fiche par fiche : les autres appareils reçoivent aussi l'effacement.
  await write('calls', S.calls.map(c => ({ k: c.id, del: true }))); await write('prospects', S.prospects.map(p => ({ k: p.id, del: true }))); await saveMeta('seq', 0);
  S.prospects = []; S.calls = []; S.seq = 0; render(); toast('Tout est effacé');
}

/* ---------- v16 étape 3 : catalogue, fiches clients, ventes et commissions ---------- */
// Commission : calculée sur le MONTANT TOTAL de la vente, quel que soit le calendrier de paiement du client.
// v33 : affichée seulement à l'administrateur (Scoring › Équipe) ; les commerciaux voient « Total des gains ».
const RATE_SELLER = 0.40;
/* Catalogue officiel : les deux grilles de Kevin (Grille tarifaire sites web + Catalogue des prestations), prix et contenus repris tels quels. */
const GRID_DOCS = { sites: 'docs/grille-sites-web.pdf', catalogue: 'docs/catalogue-prestations.pdf' };
const DEFAULT_CATALOG = [
  { id: 'sw1', cat: 'Sites web', name: 'Présence Essentielle', price: 75000, desc: 'Une vraie présence professionnelle sur Internet, simple et efficace.', doc: 'sites',
    items: ["Une page d'accueil qui présente votre entreprise et votre activité", 'Vos principaux produits ou services mis en avant', 'Vos coordonnées, vos horaires et les informations pratiques', 'Un bouton pour vous écrire directement sur WhatsApp', 'Votre emplacement sur Google Maps', 'Un site lisible sur téléphone, tablette et ordinateur', 'La configuration et la mise en ligne du site'] },
  { id: 'sw2', cat: 'Sites web', name: 'Site Vitrine', price: 100000, desc: 'Toutes vos activités présentées de façon plus complète.', doc: 'sites',
    items: ["L'histoire et la présentation de votre entreprise", 'Une rubrique pour chacun de vos services ou activités', 'Une galerie de photos', 'Vos réalisations ou vos produits mis en valeur', 'Un formulaire de contact', "Des boutons d'appel et WhatsApp", 'Votre emplacement sur Google Maps', 'Des informations organisées pour être trouvées plus facilement sur Google'] },
  { id: 'sw3', cat: 'Sites web', name: 'Site Professionnel', price: 150000, desc: 'Votre site devient un véritable outil commercial.', doc: 'sites',
    items: ['Un catalogue organisé de vos produits, services ou réalisations', 'Une page détaillée pour chacune de vos offres', 'Un classement clair par catégories', 'Des formulaires pour demander un devis, un renseignement ou une réservation', 'Les témoignages de vos clients et vos réalisations', 'Des pages optimisées pour les moteurs de recherche', 'Un site qui évolue avec vos contenus et vos offres'] },
  { id: 'sw4', cat: 'Sites web', name: 'Site Avancé', price: 200000, desc: 'Une expérience interactive qui simplifie une partie de votre travail.', doc: 'sites',
    items: ['Un catalogue enrichi et une navigation plus poussée', 'Un système de demande de réservation ou de rendez-vous', 'Des formulaires conçus pour vos besoins', "Un assistant intelligent intégré au site, qui répond à partir des informations de votre entreprise", 'Des visiteurs orientés vers le bon service', 'Des automatisations simples et des notifications, selon le projet', 'Une interface personnalisée avec des animations discrètes', 'Un site rapide et agréable sur mobile'] },
  { id: 'sw5', cat: 'Sites web', name: 'Solution Complète sur mesure', price: 250000, desc: 'Une solution numérique construite autour de votre entreprise.', doc: 'sites',
    items: ['Un site entièrement personnalisé', "Plusieurs espaces et rubriques adaptés à l'organisation de votre entreprise", 'Un site en plusieurs langues', 'Un système de réservation et la collecte des informations de vos clients', 'Des assistants intelligents configurés selon vos activités', 'La gestion et le suivi des demandes, selon le projet', "L'automatisation des échanges et de certaines tâches", 'Des connexions avec vos outils ou services externes', 'Une expérience pensée pour vos visiteurs', "Des tests, des vérifications et un accompagnement jusqu'à la mise en ligne"] },
  { id: 'sw6', cat: 'Sites web', name: 'Outils sur mesure', price: null, quote: true, desc: 'Tableau de bord, suivi des paiements, système de réservation : un outil conçu pour votre façon de travailler.', doc: 'catalogue', items: [] },
  { id: 'vd1', cat: 'Vidéos', name: 'Spot', price: 25000, desc: '1 vidéo de 30 secondes en motion design 2D, avec voix off.', doc: 'catalogue', items: [] },
  { id: 'vd2', cat: 'Vidéos', name: 'Série', price: 60000, desc: '3 vidéos de 30 secondes, ou 1 vidéo de 60 secondes en 3D.', doc: 'catalogue', items: [] },
  { id: 'vd3', cat: 'Vidéos', name: 'Pack mensuel vidéo', price: 150000, desc: '8 vidéos dans le mois.', doc: 'catalogue', items: [] },
  { id: 'vs1', cat: 'Visuels', name: 'Visuel', price: 10000, desc: '1 affiche publicitaire pour Facebook ou WhatsApp.', doc: 'catalogue', items: [] },
  { id: 'vs2', cat: 'Visuels', name: 'Kit campagne', price: 35000, desc: '5 visuels déclinés pour une même publicité : fil, story et carrousel.', doc: 'catalogue', items: [] },
  { id: 'vs3', cat: 'Visuels', name: 'Flyer imprimeur', price: 20000, desc: 'Flyer A5 recto verso, livré en PDF prêt à imprimer.', doc: 'catalogue', items: [] },
  { id: 'gp1', cat: 'Gestion de page', name: 'Animation', price: 70000, unit: '/ mois', desc: 'Sans publicité payante, rythme régulier.', doc: 'catalogue',
    items: ['Publications régulières sur votre page', '1 vidéo par semaine, soit 4 vidéos par mois'] },
  { id: 'gp2', cat: 'Gestion de page', name: 'Campagnes', price: 100000, unit: '/ mois', desc: 'Vidéos et flyers publiés, avec publicités payantes.', doc: 'catalogue', ads: true,
    items: ['1 vidéo toutes les 2 semaines', '2 flyers par semaine', 'Tout est publié sur votre page', '2 publicités payantes par semaine, choisies parmi ces contenus', 'Soit 2 vidéos et 8 flyers par mois'] },
  { id: 'gp3', cat: 'Gestion de page', name: 'Campagnes rythme soutenu', price: 150000, unit: '/ mois', desc: 'Rythme soutenu, avec publicités payantes.', doc: 'catalogue', ads: true,
    items: ['2 vidéos par semaine', '4 visuels par semaine', 'Tout est publié sur votre page', '2 publicités payantes par semaine, choisies parmi ces contenus', 'Soit 8 vidéos et 16 visuels par mois'] }
].map(m => Object.assign({ avail: true, unit: '' }, m));
const ADS_NOTE = 'Budget publicitaire à la charge du client, en plus du forfait : 2 000 FCFA par publicité, 2 publicités par semaine, soit environ 16 000 FCFA par mois.';
const catalog = () => (Array.isArray(S.catalog) && S.catalog.length && !S.catalog.every(m => /^m[1-8]$/.test(m.id) && !m.price) ? S.catalog : DEFAULT_CATALOG);
const modById = id => catalog().find(m => m.id === id);
const money = n => (Math.round(+n || 0)).toLocaleString(NPPrefs.loc()).replace(/\u202f|\u00a0/g, ' ') + ' FCFA';
const toInt = v => Math.max(0, Math.round(+String(v ?? '').replace(/[^\d]/g, '') || 0));
const saleSplit = s => { const a = +s.amount || 0, paid = Math.min(a, +s.paid || 0); return { amount: a, paid, due: a - paid }; };
const totalLabel = own => isAdmin() ? own : 'Total des gains';
const CLIENT_STATES = { opportunite: 'Opportunité', negociation: 'En négociation', gagne: 'Vente conclue', perdu: 'Perdue' };
async function saveP(p) { p.updatedAt = localISO(new Date()); await put('prospects', p); }

function clientCard(p) {
  const c = p.client, sales = p.sales || [];
  if (!c && !sales.length) return `<button class="btn block" style="margin-top:8px" data-act="clientedit" data-id="${p.id}">🗂 Créer la fiche client</button>`;
  const tot = sales.reduce((a, s) => { const x = saleSplit(s); a.amount += x.amount; a.paid += x.paid; a.due += x.due; return a; }, { amount: 0, paid: 0, due: 0 });
  const names = ids => (ids || []).map(id => modById(id)).filter(Boolean).map(m => `<span class="tag">${esc(m.name)}</span>`).join(' ') || '<span class="note">—</span>';
  const rows = [['Responsable', c && c.resp], ['WhatsApp', c && c.whatsapp ? fmtPhone(c.whatsapp) : ''], ['Secteur', c && c.sector], ['Adresse', c && c.address]].filter(x => x[1]);
  return `<div class="card cl-card">
    <div class="cl-head"><b>Fiche client</b>${c && c.state ? `<span class="tag">${esc(CLIENT_STATES[c.state] || '')}</span>` : ''}</div>
    ${rows.length ? `<dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
    <div class="cl-l">Prestations proposées</div><div>${names(c && c.offered)}</div>
    <div class="cl-l">Prestations souhaitées</div><div>${names(c && c.wanted)}</div>
    ${c && c.notes ? `<div class="cl-l">Notes</div><div style="white-space:pre-wrap;font-size:14px">${esc(c.notes)}</div>` : ''}
    <div class="cl-l">Ventes</div>
    ${sales.length ? sales.map(s => { const x = saleSplit(s); return `<button class="sale-row" data-act="saleedit" data-id="${p.id}" data-sale="${s.id}" data-lp="sale">
        <span><b>${esc(s.label)}</b><small>${fmtWhen(s.at, false)} · encaissé ${money(x.paid)}</small></span><b>${money(x.amount)}</b></button>`; }).join('') +
      `<div class="split">
        <div><small>${totalLabel('Total vendu')}</small><b>${money(tot.amount)}</b></div>
        <div><small>Encaissé</small><b>${money(tot.paid)}</b></div>
        <div><small>Reste à encaisser</small><b class="${tot.due ? 'c-due' : ''}">${money(tot.due)}</b></div></div>`
      : '<div class="note">Aucune vente</div>'}
    <div class="grid2" style="margin-top:10px"><button class="btn" data-act="clientedit" data-id="${p.id}">✎ Fiche client</button><button class="btn primary" data-act="saleedit" data-id="${p.id}">＋ Vente</button></div>
  </div>`;
}
function openClientEdit(id) {
  const p = byId(id); if (!p) return;
  const c = p.client || { resp: '', whatsapp: p.whatsapp || '', sector: p.domain || '', address: p.city || '', offered: [], wanted: [], state: 'opportunite', notes: '' };
  const box = (name, sel) => catalog().map(m => `<label class="chk"><input type="checkbox" name="${name}" value="${m.id}" ${(sel || []).includes(m.id) ? 'checked' : ''}><span>${esc(m.name)}</span></label>`).join('');
  openSheet(`<div class="sh-title">Fiche client</div><div class="sh-sub">${esc(p.name)}</div>
    <div class="field"><label for="clResp">Responsable</label><input id="clResp" value="${esc(c.resp)}" placeholder="Nom du décideur"></div>
    <div class="field"><label for="clWa">WhatsApp</label><input id="clWa" type="tel" value="${c.whatsapp ? esc(fmtPhone(c.whatsapp)) : ''}"></div>
    <div class="field"><label for="clSec">Secteur d'activité</label><input id="clSec" value="${esc(c.sector)}"></div>
    <div class="field"><label for="clAdr">Adresse</label><input id="clAdr" value="${esc(c.address)}"></div>
    <div class="field"><label for="clSt">État commercial</label><select id="clSt">${Object.entries(CLIENT_STATES).map(([k, l]) => `<option value="${k}" ${k === c.state ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field"><label>Prestations proposées</label><div class="chk-grid">${box('off', c.offered)}</div></div>
    <div class="field"><label>Prestations souhaitées</label><div class="chk-grid">${box('want', c.wanted)}</div></div>
    <div class="field"><label for="clNotes">Notes</label><textarea id="clNotes" rows="3">${esc(c.notes)}</textarea></div>
    <button class="btn primary block" id="clSave">Enregistrer la fiche</button>
    <button class="btn ghost block" data-open="${p.id}">Revenir à la fiche</button>`);
  $('#clSave').onclick = async () => {
    const vals = n => [...document.querySelectorAll(`input[name="${n}"]:checked`)].map(i => i.value);
    p.client = { resp: $('#clResp').value.trim(), whatsapp: $('#clWa').value.trim(), sector: $('#clSec').value.trim(), address: $('#clAdr').value.trim(),
      state: $('#clSt').value, offered: vals('off'), wanted: vals('want'), notes: $('#clNotes').value.trim() };
    await saveP(p); openProspect(p.id); render(); toast('Fiche client enregistrée ✓');
  };
}
function openSaleEdit(id, saleId, modId) {
  const p = byId(id); if (!p) return;
  const pm = modId && modById(modId);
  const s = (p.sales || []).find(x => x.id === saleId) || { id: '', moduleId: pm ? pm.id : '', label: pm ? pm.name + (pm.unit ? ' (1 mois)' : '') : '', amount: pm && pm.price ? pm.price : 0, paid: 0, at: localISO(new Date()).slice(0, 10) };
  const mods = catalog().filter(m => m.avail !== false || m.id === s.moduleId);
  openSheet(`<div class="sh-title">${s.id ? 'Vente' : 'Enregistrer une vente'}</div><div class="sh-sub">${esc(p.name)}</div>
    <div class="field"><label for="slMod">Prestation du catalogue</label><select id="slMod"><option value="">Autre (saisie libre)</option>${mods.map(m => `<option value="${m.id}" ${m.id === s.moduleId ? 'selected' : ''}>${esc(m.name)}${m.price ? ' · ' + money(m.price) : ''}</option>`).join('')}</select></div>
    <div class="field"><label for="slLbl">Intitulé</label><input id="slLbl" value="${esc(s.label)}" placeholder="Ex. Site vitrine 5 pages"></div>
    <div class="grid2"><div class="field"><label for="slAmt">Montant total vendu (FCFA)</label><input id="slAmt" inputmode="numeric" value="${s.amount || ''}"></div>
      <div class="field"><label for="slPaid">Déjà encaissé (FCFA)</label><input id="slPaid" inputmode="numeric" value="${s.paid || ''}"></div></div>
    <div class="field"><label for="slAt">Date de la vente</label><input id="slAt" type="date" value="${esc(String(s.at).slice(0, 10))}"></div>
    <div class="split" id="slSplit"></div>
    <button class="btn primary block" id="slSave">Enregistrer la vente</button>
    ${s.id ? '<button class="btn danger block" style="margin-top:8px" id="slDel">Supprimer cette vente</button>' : ''}
    <button class="btn ghost block" data-open="${p.id}">Revenir à la fiche</button>`);
  const upd = () => { const x = saleSplit({ amount: toInt($('#slAmt').value), paid: toInt($('#slPaid').value) });
    $('#slSplit').innerHTML = `<div><small>Reste à encaisser</small><b>${money(x.due)}</b></div>`; };
  $('#slMod').onchange = () => { const m = modById($('#slMod').value); if (m) { if (!$('#slLbl').value.trim()) $('#slLbl').value = m.name; if (m.price && !toInt($('#slAmt').value)) $('#slAmt').value = m.price; } upd(); };
  ['#slAmt', '#slPaid'].forEach(k => $(k).oninput = upd); upd();
  $('#slSave').onclick = async () => {
    const amount = toInt($('#slAmt').value), paid = toInt($('#slPaid').value), label = $('#slLbl').value.trim() || (modById($('#slMod').value) || {}).name || '';
    if (!label) return toast('Indique la prestation vendue');
    if (!amount) return toast('Indique le montant total vendu');
    if (paid > amount) return toast("L'encaissé ne peut pas dépasser le montant vendu");
    const row = { id: s.id || uid(), moduleId: $('#slMod').value, label, amount, paid, at: $('#slAt').value || localISO(new Date()).slice(0, 10) };
    p.sales = [...(p.sales || []).filter(x => x.id !== row.id), row].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    if (!p.client) p.client = { resp: '', whatsapp: p.whatsapp || '', sector: p.domain || '', address: p.city || '', offered: [], wanted: [], state: 'gagne', notes: '' };
    else if (p.client.state !== 'gagne') p.client.state = 'gagne';
    await saveP(p); openProspect(p.id); render(); toast('Vente enregistrée ✓');
  };
  if ($('#slDel')) $('#slDel').onclick = async () => { if (!await NPPrefs.ask('Supprimer cette vente ?')) return; p.sales = (p.sales || []).filter(x => x.id !== s.id); await saveP(p); openProspect(p.id); render(); toast('Vente supprimée'); };
}
/* Meilleures heures : taux de décroché par heure (30 derniers jours, sinon tout le journal) */
function bestHours() {
  let r = hourRates(30), tot = Object.values(r).reduce((a, x) => a + x.n, 0);
  if (tot < 15) { r = hourRates(); tot = Object.values(r).reduce((a, x) => a + x.n, 0); }
  const hs = Object.keys(r).map(Number).filter(h => r[h].n >= 2).sort((a, b) => a - b);
  if (tot < 8 || !hs.length) return `<h2>Meilleures heures</h2><div class="card"><div class="note">Pas encore assez d'appels</div></div>`;
  const rate = h => r[h].ok / r[h].n;
  const top = hs.filter(h => r[h].n >= 3).sort((a, b) => rate(b) - rate(a)).slice(0, 2);
  return `<h2>Meilleures heures${top.length ? `<span class="count">${top.map(h => h + ' h').join(' · ')}</span>` : ''}</h2>
    <div class="card hours">${hs.map(h => `<div class="hr-row ${top.includes(h) ? 'best' : ''}"><b>${h} h</b><div class="bar"><i style="width:${Math.round(rate(h) * 100)}%"></i></div><span>${Math.round(rate(h) * 100)} %<small>${r[h].n}</small></span></div>`).join('')}</div>`;
}
/* ---------- Tarifs : les grilles pendant et après l'appel ---------- */
const docUrl = k => new URL(GRID_DOCS[k] || GRID_DOCS.sites, location.href).href;
const priceLabel = m => m.quote || !m.price ? 'Sur devis' : money(m.price) + (m.unit ? ' ' + m.unit : '');
function offerText(m, p) {
  const c = (p && p.client && p.client.resp) || '';
  return [`Bonjour${c ? ' ' + c : ''}, voici la formule ${m.name} : ${priceLabel(m)}.`, m.desc, ...(m.items || []).map(x => '• ' + x), m.ads ? ADS_NOTE : '',
    `Grille complète : ${docUrl(m.doc)}`].filter(Boolean).join('\n');
}
const mailHref = (p, subject, body) => `mailto:${encodeURIComponent((p && p.email) || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body + (S.userName ? '\n\n' + S.userName : ''))}`;
function openTarifs(id, cat) {
  const p = id ? byId(id) : null, cats = [...new Set(catalog().filter(m => m.avail !== false).map(m => m.cat))];
  cat = cats.includes(cat) ? cat : cats[0];
  const mods = catalog().filter(m => m.avail !== false && m.cat === cat), num = p ? waNum(p) : '';
  const doc = mods[0] && mods[0].doc || 'catalogue';
  const gridTxt = `${p && p.client && p.client.resp ? 'Bonjour ' + p.client.resp : 'Bonjour'}, voici notre grille tarifaire${p ? ' pour ' + p.name : ''} : ${docUrl(doc)}`;
  openSheet(`<div class="sh-title">Tarifs</div>${p ? `<div class="sh-sub">${esc(p.name)}</div>` : ''}
    <div class="chips" style="margin-top:10px">${cats.map(c => `<button class="chip sm ${c === cat ? 'on' : ''}" data-act="tarifs" data-id="${p ? p.id : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    ${mods.map(m => `<div class="card offer"><div class="of-head"><b>${esc(m.name)}</b><span class="of-price">${esc(priceLabel(m))}</span></div>
      <div class="note">${esc(m.desc || '')}</div>
      ${(m.items || []).length ? `<ul class="of-items">${m.items.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${m.ads ? `<div class="note of-ads">${esc(ADS_NOTE)}</div>` : ''}
      ${p ? `<div class="of-acts">${num ? `<a class="chip sm wa" href="${waHref(num)}?text=${encodeURIComponent(offerText(m, p))}" target="_blank" rel="noopener" data-calling="${p.id}" data-via="whatsapp" data-phone="${esc(num)}">${NPPrefs.icon('wa')}WhatsApp</a>` : ''}
        <a class="chip sm" href="${mailHref(p, m.name + ' · ' + priceLabel(m), offerText(m, p))}">E-mail</a>
        ${m.price ? `<button class="chip sm on" data-act="sell" data-id="${p.id}" data-mod="${m.id}">Vendre</button>` : ''}</div>` : ''}</div>`).join('')}
    ${p ? `<div class="of-grid"><b>Grille complète (PDF)</b><div class="of-acts">${num ? `<a class="chip sm wa" href="${waHref(num)}?text=${encodeURIComponent(gridTxt)}" target="_blank" rel="noopener" data-calling="${p.id}" data-via="whatsapp" data-phone="${esc(num)}">${NPPrefs.icon('wa')}WhatsApp</a>` : ''}
      <a class="chip sm" href="${mailHref(p, 'Grille tarifaire', gridTxt)}">E-mail</a><a class="chip sm" href="${GRID_DOCS[doc]}" target="_blank" rel="noopener">Ouvrir</a></div></div>` : ''}
    <button class="btn ghost block" ${p ? `data-open="${p.id}"` : 'data-close'}>${p ? 'Revenir à la fiche' : 'Fermer'}</button>`);
}
/* ---------- Messages WhatsApp prêts (rien ne part sans appuyer sur Envoyer dans WhatsApp) ---------- */
const WA_KEYS = ['intro', 'grille', 'relance'];
const WA_DEFAULT = {
  intro: { name: 'Présentation', text: "Bonjour {contact}, ici {moi}. Je vous écris au sujet de {entreprise} : j'aide les entreprises du domaine {domaine} à attirer plus de clients grâce à un site web et une présence en ligne soignée. Je peux vous montrer quelques exemples ?" },
  grille: { name: 'Grille tarifaire', text: 'Bonjour {contact}, comme convenu, voici notre grille tarifaire pour {entreprise} : {grille} Je reste disponible pour en parler au moment qui vous arrange.' },
  relance: { name: 'Relance', text: 'Bonjour {contact}, je reviens vers vous pour {entreprise}. Avez-vous pu regarder ma proposition ? Je peux vous appeler quand vous voulez.' }
};
const waTpl = () => Object.fromEntries(WA_KEYS.map(k => [k, Object.assign({}, WA_DEFAULT[k], (S.waTpl || {})[k] || {})]));
const waNum = p => p.whatsapp || (p.phones || [])[0] || '';
function waText(k, p) {
  const c = (p.client && p.client.resp) || '';
  let t = waTpl()[k].text;
  if (!S.userName) t = t.replace(/,? ?(ici|je suis|c'est) \{moi\}[.,!]?/gi, '.');
  return t
    .replace(/ ?\{contact\}/g, c ? ' ' + c : '').replace(/\{entreprise\}/g, p.name || '').replace(/\{domaine\}/g, (p.domain || '').toLowerCase()).replace(/\{grille\}/g, docUrl('sites'))
    .replace(/ ?\{moi\}/g, S.userName ? ' ' + S.userName : '').replace(/ici\./, 'ici.').replace(/\s+([,.])/g, '$1').replace(/Bonjour,? /, c ? 'Bonjour ' : 'Bonjour, ').trim();
}
function waCard() {
  const t = waTpl();
  return `<h2>Messages WhatsApp</h2><div class="card set-card">
    ${WA_KEYS.map(k => `<button class="set-row${t[k].off ? ' off' : ''}" data-act="waedit" data-id="${k}" data-lp="wa"><span><b>${esc(t[k].name)}</b><small>${esc(t[k].text.slice(0, 70))}…</small></span>${NPPrefs.icon('arrow')}</button>`).join('')}</div>`;
}
function openWaEdit(k) {
  const m = waTpl()[k]; if (!m) return;
  openSheet(`<div class="sh-title">${esc(m.name)}</div>
    <div class="field"><label for="waName">Nom</label><input id="waName" value="${esc(m.name)}"></div>
    <div class="field"><label for="waText">Message</label><textarea id="waText" rows="6">${esc(m.text)}</textarea>
      <div class="quick">${['{entreprise}', '{contact}', '{domaine}', '{moi}', '{grille}'].map(v => `<button class="chip sm" type="button" data-wv="${v}">${v}</button>`).join('')}</div></div>
    <button class="btn primary block" id="waSave">Enregistrer</button>
    <button class="btn ghost block" id="waReset">Texte d'origine</button>
    <button class="btn ghost block" data-close>Annuler</button>`);
  $('#sheetBody').querySelectorAll('[data-wv]').forEach(b => b.onclick = e => { e.stopPropagation(); const ta = $('#waText'), i = ta.selectionStart ?? ta.value.length; ta.value = ta.value.slice(0, i) + b.dataset.wv + ta.value.slice(ta.selectionEnd ?? i); ta.focus(); });
  const store = async row => { const all = Object.assign({}, S.waTpl || {}); if (row) all[k] = row; else delete all[k]; S.waTpl = all; await saveMeta('waTpl', all); closeSheet(); render(); };
  $('#waSave').onclick = async () => { const text = $('#waText').value.trim(); if (!text) return toast('Le message est vide'); await store({ name: $('#waName').value.trim() || WA_DEFAULT[k].name, text }); toast('Message enregistré ✓'); };
  $('#waReset').onclick = async () => { await store(null); toast("Texte d'origine remis"); };
}
function catalogCard() {
  return `<h2>Catalogue des prestations</h2><div class="card set-card">
    ${catalog().map(m => `<button class="set-row" data-act="modedit" data-id="${m.id}" data-lp="md"><span><b>${esc(m.name)}</b><small>${esc(m.cat || '')} · ${esc(priceLabel(m))}${m.avail === false ? ' · indisponible' : ''}</small></span>${NPPrefs.icon('arrow')}</button>`).join('')}
    <button class="set-row" data-act="modedit" data-id=""><span><b>＋ Ajouter une prestation</b></span></button></div>`;
}
function openModEdit(id) {
  const m = catalog().find(x => x.id === id) || { id: '', name: '', desc: '', price: null, cat: '', avail: true, unit: '', items: [] };
  openSheet(`<div class="sh-title">${m.id ? 'Prestation' : 'Nouvelle prestation'}</div>
    <div class="field"><label for="mdName">Nom</label><input id="mdName" value="${esc(m.name)}"></div>
    <div class="field"><label for="mdCat">Catégorie</label><input id="mdCat" value="${esc(m.cat)}" placeholder="Sites web, Publicité…"></div>
    <div class="field"><label for="mdPrice">Tarif (FCFA)</label><input id="mdPrice" inputmode="numeric" value="${m.price || ''}" placeholder="Laisser vide si à définir"></div>
    <div class="field"><label for="mdUnit">Facturation</label><select id="mdUnit"><option value="" ${!m.unit ? 'selected' : ''}>Une fois</option><option value="/ mois" ${m.unit ? 'selected' : ''}>Par mois</option></select></div>
    <div class="field"><label for="mdDesc">Description</label><textarea id="mdDesc" rows="3">${esc(m.desc)}</textarea></div>
    <div class="field"><label for="mdItems">Ce qui est inclus (une ligne par élément)</label><textarea id="mdItems" rows="5">${esc((m.items || []).join('\n'))}</textarea></div>
    <label class="set-row toggle"><span><b>Disponible à la vente</b></span><input type="checkbox" id="mdAv" ${m.avail !== false ? 'checked' : ''}></label>
    <button class="btn primary block" id="mdSave">Enregistrer</button>
    ${m.id ? '<button class="btn danger block" style="margin-top:8px" id="mdDel">Retirer du catalogue</button>' : ''}
    <button class="btn ghost block" data-close>Annuler</button>`);
  const store = async list => { S.catalog = list; await saveMeta('catalog', list); closeSheet(); render(); };
  $('#mdSave').onclick = async () => {
    const name = $('#mdName').value.trim(); if (!name) return toast('Indique le nom de la prestation');
    const row = Object.assign({}, m, { id: m.id || 'm' + uid(), name, cat: $('#mdCat').value.trim(), price: toInt($('#mdPrice').value) || null, quote: !toInt($('#mdPrice').value), unit: $('#mdUnit').value, desc: $('#mdDesc').value.trim(),
      items: $('#mdItems').value.split('\n').map(x => x.trim()).filter(Boolean), avail: $('#mdAv').checked });
    await store(m.id ? catalog().map(x => x.id === m.id ? row : x) : [...catalog(), row]); toast('Catalogue mis à jour ✓');
  };
  if ($('#mdDel')) $('#mdDel').onclick = async () => { if (!await NPPrefs.ask(`Retirer « ${m.name} » du catalogue ? Les ventes déjà enregistrées restent.`)) return; await store(catalog().filter(x => x.id !== m.id)); toast('Prestation retirée'); };
}
// Scoring : chiffres réels de la période (appels du journal, ventes enregistrées sur les fiches).
function salesIn(r) {
  const out = [];
  S.prospects.forEach(p => (p.sales || []).forEach(s => { const d = String(s.at).slice(0, 10); if (d >= r.from && d <= r.to) out.push(Object.assign({ p }, s)); }));
  return out;
}
function scoringMoney(r) {
  const ss = salesIn(r), t = ss.reduce((a, s) => { const x = saleSplit(s); a.amount += x.amount; a.paid += x.paid; a.due += x.due; return a; }, { amount: 0, paid: 0, due: 0 });
  return `<h2>${isAdmin() ? 'Ventes et commissions' : 'Ventes'}<span class="count">${ss.length}</span></h2>
    <div class="card"><div class="split big">
      <div><small>${totalLabel("Chiffre d'affaires")}</small><b>${money(t.amount)}</b></div>
      <div><small>Encaissé</small><b>${money(t.paid)}</b></div>
      <div><small>Reste à encaisser</small><b class="${t.due ? 'c-due' : ''}">${money(t.due)}</b></div></div>
    ${ss.length ? `<div style="margin-top:10px">${ss.map(s => `<button class="sale-row" data-open="${s.p.id}"><span><b>${esc(s.label)}</b><small>${esc(s.p.name)} · ${fmtWhen(s.at, false)}</small></span><b>${money(s.amount)}</b></button>`).join('')}</div>`
      : `<div class="note" style="margin-top:8px">Aucune vente</div>`}</div>`;
}
/* ---------- Administrateur : équipe et scoring collectif ---------- */
const isAdmin = () => !!(window.NPSync && NPSync.isAdmin);
const who = u => u.name || u.email.split('@')[0];
async function loadTeamScore() {
  const box = $('#teamScore'); if (!box) return;
  const r = statRange();
  let d; try { d = await NPSync.admin.scoring(r.from, r.to); } catch (e) { box.innerHTML = `<div class="card"><div class="note">${esc(e.code === 'net' ? 'Hors ligne' : e.message)}</div></div>`; return; }
  if (!$('#teamScore')) return;
  const rows = d.rows, sum = k => rows.reduce((a, x) => a + (x[k] || 0), 0);
  const comm = x => x.role === 'admin' ? 0 : Math.round(x.ca * RATE_SELLER);
  const commTot = rows.reduce((a, x) => a + comm(x), 0), caTot = sum('ca');
  const K = [['calls', 'Appels'], ['reached', 'Contacts'], ['qual', 'Qualifiés'], ['rdvev', 'RDV éventuels'], ['rdv', 'RDV pris'], ['clients', 'Clients']];
  box.innerHTML = `<div class="card hero"><div class="sub">Équipe · ${esc(rangeLabel(r))} · ${rows.length} compte${rows.length > 1 ? 's' : ''}</div>
      <div class="kpis kpis4">${K.map(([k, l]) => `<div class="kpi"><b>${sum(k)}</b><small>${l}</small></div>`).join('')}</div></div>
    <div class="card"><div class="split big">
      <div><small>Chiffre d'affaires</small><b>${money(caTot)}</b></div>
      <div><small>Commissions commerciaux</small><b class="c-sel">${money(commTot)}</b></div>
      <div><small>Part Pulse Work</small><b>${money(caTot - commTot)}</b></div>
      <div><small>Encaissé</small><b>${money(sum('paid'))}</b></div></div></div>
    <h2>Par compte</h2>
    ${rows.map(x => `<div class="card team-row"><div class="tr-head"><b>${esc(who(x))}</b>${x.role === 'admin' ? '<span class="badge b-violet">Admin</span>' : ''}<small>${esc(x.email)}</small></div>
      <div class="tr-nums">${K.map(([k, l]) => `<span><b>${x[k] || 0}</b><small>${l}</small></span>`).join('')}</div>
      <div class="tr-money"><span>CA <b>${money(x.ca)}</b></span>${x.role === 'admin' ? '' : `<span>Commission <b class="c-sel">${money(comm(x))}</b></span>`}</div></div>`).join('')}`;
}
function teamCard() {
  return `<h2>Équipe</h2><div class="card set-card"><div id="teamList"><div class="note" style="padding:12px">…</div></div>
    <button class="set-row" data-act="teamadd"><span><b>＋ Ajouter un compte</b></span></button></div>
    <h2>Formation</h2><div class="card set-card">
      <label class="set-row toggle"><span><b>Exigée pour les nouveaux comptes</b></span><input type="checkbox" id="trOn" disabled></label>
      <button class="set-row" data-act="trvoir"><span><b>Voir la formation</b></span><i class="chev">›</i></button></div>`;
}
async function loadTeam() {
  const box = $('#teamList'); if (!box) return;
  let d; try { d = await NPSync.admin.users(); } catch (e) { box.innerHTML = `<div class="note" style="padding:12px">${esc(e.code === 'net' ? 'Hors ligne' : e.message)}</div>`; return; }
  if (!$('#teamList')) return;
  teamMail = !!d.mail;
  teamUsers = d.users;
  const tr = $('#trOn'); if (tr) { tr.checked = !!d.formation; tr.disabled = false; tr.onchange = () => trainSwitch(tr); }
  const sub = u => (trainLine(u) ? esc(trainLine(u)) + ' · ' : '') + esc(u.email) + (u.disabled ? ' · désactivé' : u.lastSeen ? ' · vu ' + fmtWhen(localISO(new Date(u.lastSeen))) : (u.role === 'admin' ? '' : ' · jamais connecté'));
  box.innerHTML = d.users.map(u => u.role === 'admin'
    ? `<div class="set-row"><span><b>${esc(who(u))} · Admin</b><small>${sub(u)}</small></span></div>`
    : `<button class="set-row${u.disabled ? ' off' : ''}" data-act="teamopen" data-id="${esc(u.id)}" data-lp="mb"><span><b>${esc(who(u))}</b><small>${sub(u)}</small></span><i class="chev">›</i></button>`).join('');
}
const genPass = () => { const a = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = new Uint32Array(12); crypto.getRandomValues(b); return [...b].map(x => a[x % a.length]).join(''); };
let teamMail = false, teamUsers = [];
/* ---------- Formation d'un commercial (administrateur, v35) ---------- */
// Une ligne sur son parcours ; rien pour un compte d'avant la formation, resté ouvert.
function trainLine(u) {
  const f = u.f; if (!f) return '';
  if (f.access === 'bloque') return 'Accès bloqué';
  if (f.reussi) return 'Formé' + (f.note == null ? '' : ` · ${f.note} sur 10`);
  if (f.access === 'formation') return f.echecs ? `Petit test raté ${f.echecs} fois` : f.vus ? `En formation · ${f.vus} vidéo${f.vus > 1 ? 's' : ''} vue${f.vus > 1 ? 's' : ''}` : 'En formation';
  return f.vus || f.echecs ? 'Dispensé' : '';
}
const netMsg = e => e.code === 'net' ? 'Hors ligne' : e.message;
async function trainSwitch(box) {
  const on = box.checked; box.disabled = true;
  try { await NPSync.admin.training({ on }); toast(on ? 'Formation exigée ✓' : 'Formation retirée'); } catch (e) { box.checked = !on; toast(netMsg(e)); }
  box.disabled = false;
}
function trainBlock(u) {
  const f = u.f; if (!f) return ''; const id = esc(u.id), on = (v, t) => `<button class="${f.access === v ? 'on' : ''}" data-act="teamaccess" data-id="${id}" data-v="${v}" aria-pressed="${f.access === v}">${t}</button>`;
  return `<div class="mb-form"><h2>Formation</h2><div class="sh-sub">${esc(trainLine(u) || 'Accès ouvert')}</div>
    <div class="seg scope">${on('formation', 'En formation')}${on('ouvert', 'Ouvert')}${on('bloque', 'Bloqué')}</div>
    ${f.access === 'formation' ? `<div class="card set-card"><label class="set-row toggle"><span><b>Vidéos exigées</b></span><input type="checkbox" data-tr="video" ${f.video ? 'checked' : ''}></label>
      <label class="set-row toggle"><span><b>Petit test exigé</b></span><input type="checkbox" data-tr="test" ${f.test ? 'checked' : ''}></label></div>` : ''}
    <div id="mbTries"></div>
    ${f.vus || f.reussi || f.echecs ? `<button class="btn block" data-act="teamredo" data-id="${id}">Refaire toute la formation</button>` : ''}</div>`;
}
function drawTrain(u) {
  const box = $('#mbTrain'); if (!box) return; box.innerHTML = trainBlock(u);
  box.querySelectorAll('[data-tr]').forEach(x => { x.onchange = async () => {
    try { u.f = (await NPSync.admin.training({ id: u.id, [x.dataset.tr]: x.checked })).f; if (u.f.access === 'ouvert') toast(`Accès ouvert à ${who(u)} ✓`); } catch (e) { toast(netMsg(e)); }
    drawTrain(u);
  }; });
  if (u.f && u.f.note != null) NPSync.admin.essais(u.id).then(d => {
    const t = $('#mbTries'); if (!t || !d.essais.length) return;
    t.innerHTML = d.essais.map((a, i) => `<details class="try" ${i ? '' : 'open'}><summary><b>${a.note} sur 10</b><small>${fmtWhen(localISO(new Date(a.at)))}</small></summary>${a.erreurs.map(x => `<div class="err"><b>${esc(x.q)}</b>${x.t ? `<small>« ${esc(x.t)} »</small>` : ''}</div>`).join('') || '<div class="err"><small>Aucune erreur</small></div>'}</details>`).join('');
  }).catch(() => {});
}
async function teamAccess(id, v) {
  const u = teamUsers.find(x => x.id === id); if (!u || u.f.access === v) return;
  const q = v === 'bloque' ? `Bloquer l'accès de ${who(u)} ? Ses fiches sont gardées.` : v === 'formation' ? `Mettre ${who(u)} en formation ? Son accès s'ouvre après le petit test. Ses fiches sont gardées.` : u.f.access === 'formation' ? `Dispenser ${who(u)} de formation ? Son accès s'ouvre tout de suite.` : '';
  if (q && !await NPPrefs.ask(q)) return;
  try { u.f = (await NPSync.admin.training({ id, access: v, ...(v === 'formation' && u.f.reussi ? { recommencer: true } : {}) })).f; toast(v === 'bloque' ? 'Accès bloqué' : u.f.access === 'ouvert' ? 'Accès ouvert ✓' : 'En formation ✓'); drawTrain(u); loadTeam(); } catch (e) { toast(netMsg(e)); }
}
async function teamRedo(id) {
  const u = teamUsers.find(x => x.id === id); if (!u || !await NPPrefs.ask(`${who(u)} refait toute la formation ? Son accès s'ouvre de nouveau après le petit test.`)) return;
  try { u.f = (await NPSync.admin.training({ id, recommencer: true, access: 'formation' })).f; toast('En formation ✓'); drawTrain(u); loadTeam(); } catch (e) { toast(netMsg(e)); }
}

/* ---------- Envoyer des fiches à un commercial (administrateur, v35) ---------- */
let sendTo = null;
async function prepSend(id, text, file) {
  const u = teamUsers.find(x => x.id === id); if (!u) return;
  const { backup, mapped, defDomain } = readProspects(text);
  if (backup || !mapped.length) { toast(backup ? 'Ce fichier est une sauvegarde, pas une liste de prospects' : 'Aucune ligne exploitable dans ce fichier'); return; }
  mapped.forEach(r => { r.domain = r.domain || defDomain; });
  if (!mapped.some(r => !r.domain)) return checkSend(u, mapped, file);
  openSheet(`<div class="sh-title">Envoyer à ${esc(who(u))}</div><div class="sh-sub">${esc(file)}</div>
    <div class="field"><label for="snDom">Niche</label><input id="snDom" list="domList" placeholder="Ex. Immobilier" autocomplete="off">
      <datalist id="domList">${S.domains.map(d => `<option value="${esc(d)}">`).join('')}</datalist></div>
    <button class="btn primary block" id="snNext">Continuer</button><button class="btn ghost block" data-close>Annuler</button>`);
  $('#snNext').onclick = () => { const dom = $('#snDom').value.trim(); if (!dom) { toast('Indique une niche'); return; } checkSend(u, mapped.map(r => ({ ...r, domain: r.domain || dom })), file); };
}
async function checkSend(u, rows, file) {
  const marks = r => r.phones.length ? r.phones.map(p => `${r.domain}|${phoneKey(p)}`) : [`${r.domain}|n:${r.name.replace(/[A-Z]/g, c => c.toLowerCase())}`]; // même règle que le serveur
  const seen = new Set(), uniq = rows.filter(r => { const m = marks(r); if (m.some(x => seen.has(x))) return false; m.forEach(x => seen.add(x)); return true; });
  openSheet(`<div class="sh-title">Envoyer à ${esc(who(u))}</div><div class="sh-sub">${esc(file)}</div><div id="snBody"><div class="note" style="padding:12px 0">…</div></div>`);
  let c; try { c = await NPSync.admin.envoi({ id: u.id, verifier: { reperes: [...seen].slice(0, 15000), cles: [...new Set(uniq.flatMap(r => r.phones.map(phoneKey)))] } }); } catch (e) { const b = $('#snBody'); if (b) b.innerHTML = `<div class="note">${esc(netMsg(e))}</div>`; return; }
  const box = $('#snBody'); if (!box) return;
  const has = new Set(c.deja), news = uniq.filter(r => !marks(r).some(x => has.has(x))), other = news.filter(r => r.phones.some(p => c.ailleurs[phoneKey(p)])), names = [...new Set(other.flatMap(r => r.phones.map(p => c.ailleurs[phoneKey(p)]).filter(Boolean)))].map(i => teamUsers.find(x => x.id === i)).filter(Boolean).map(who);
  const line = (t, n) => n ? `<dt>${t}</dt><dd>${n}</dd>` : '', doms = [...new Set(rows.map(r => r.domain))];
  box.innerHTML = `<dl class="kv"><dt>Niche</dt><dd>${esc(doms.join(', '))}</dd><dt>Nouvelles fiches</dt><dd>${news.length}</dd>${line(`Déjà chez ${esc(who(u))}`, uniq.length - news.length)}${line('En double dans le fichier', rows.length - uniq.length)}${line('Sans numéro', news.filter(r => !r.phones.length).length)}${line(`Déjà chez ${esc(names.join(', ') || 'un autre commercial')}`, other.length)}</dl>
    ${other.length ? `<div class="card set-card"><label class="set-row toggle"><span><b>Envoyer aussi ces ${other.length} fiche${other.length > 1 ? 's' : ''}</b></span><input type="checkbox" id="snAll"></label></div>` : ''}
    <button class="btn primary block" style="margin-top:14px" id="snGo"></button><button class="btn ghost block" data-close>Annuler</button>`;
  const go = $('#snGo'), pick = () => ($('#snAll') && !$('#snAll').checked ? news.filter(r => !other.includes(r)) : news), label = () => { const n = pick().length; go.textContent = n ? `Envoyer ${n} fiche${n > 1 ? 's' : ''}` : 'Aucune nouvelle fiche'; go.disabled = !n; };
  if ($('#snAll')) $('#snAll').onchange = label; label();
  const lot = uid() + '-' + uid(), at = localISO(new Date()); let list = null, sent = 0, added = 0;
  go.onclick = async () => {
    if (!list) list = pick().map(r => ({ id: uid(), ...r, num: undefined })); go.disabled = true; if ($('#snAll')) $('#snAll').disabled = true;
    try {
      while (sent < list.length) { // par paquets ; coupé en route, le même envoi reprend où il en était
        let n = 0, size = 0; const part = []; while (sent + n < list.length && n < 300 && (!n || size < 600000)) { const f = list[sent + n]; size += JSON.stringify(f).length; part.push(f); n++; }
        go.textContent = `Envoi… ${sent} sur ${list.length}`; added += (await NPSync.admin.envoi({ id: u.id, lot, at, fiches: part })).ajoutees; sent += n;
      }
      toast(`${added} fiche${added > 1 ? 's' : ''} envoyée${added > 1 ? 's' : ''} à ${who(u)} ✓`); if (go.isConnected) openMember(u.id);
    } catch (e) { toast(netMsg(e)); go.textContent = sent ? `Reprendre, ${sent} sur ${list.length}` : 'Réessayer'; go.disabled = false; }
  };
}
function sendsBlock(u, ps) { // les envois faits, du plus récent au plus ancien
  const lots = {}; ps.forEach(p => { if (p.lot) { const l = lots[p.lot] = lots[p.lot] || { at: p.lotAt, n: 0, doms: new Set() }; l.n++; l.doms.add(p.domain); } });
  const l = Object.entries(lots).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 8); if (!l.length) return '';
  return `<div class="card set-card mb-lots">${l.map(([k, x]) => `<div class="set-row static"><span><b>${x.n} fiche${x.n > 1 ? 's' : ''} · ${esc([...x.doms].join(', '))}</b><small>${fmtWhen(x.at)}</small></span><button class="btn small" data-act="teamundo" data-id="${esc(u.id)}" data-lot="${esc(k)}" data-n="${x.n}">Retirer</button></div>`).join('')}</div>`;
}
async function undoSend(id, lot, n) {
  const u = teamUsers.find(x => x.id === id); if (!u || !await NPPrefs.ask(`Retirer ces ${n} fiches à ${who(u)} ? Celles déjà appelées ou modifiées restent.`)) return;
  try { const r = await NPSync.admin.retirer(id, lot); toast(`${r.retirees} retirée${r.retirees > 1 ? 's' : ''}${r.gardees ? `, ${r.gardees} gardée${r.gardees > 1 ? 's' : ''}` : ''}`); openMember(id); } catch (e) { toast(netMsg(e)); }
}
// Fiche d'un commercial (administrateur) : ses chiffres, ses fiches en lecture seule, et la gestion du compte.
async function openMember(id) {
  const u = teamUsers.find(x => x.id === id); if (!u) return;
  openSheet(`<div class="sh-title">${esc(who(u))}</div><div class="sh-sub">${esc(u.email)}${u.disabled ? ' · désactivé' : ''}</div><div id="mbBody"><div class="note" style="padding:12px 0">…</div></div>`);
  let d; try { d = await NPSync.admin.data(id); } catch (e) { const b = $('#mbBody'); if (b) b.innerHTML = `<div class="note">${esc(e.code === 'net' ? 'Hors ligne' : e.message)}</div>`; return; }
  const box = $('#mbBody'); if (!box) return;
  const today = dayKey(new Date()), cs = d.calls.filter(c => c.outcome !== 'note' && c.outcome !== 'statut');
  const n = st => d.prospects.filter(p => st.includes(p.status)).length;
  const ps = [...d.prospects].sort((a, b) => (b.lastCallAt || b.updatedAt || '').localeCompare(a.lastCallAt || a.updatedAt || ''));
  box.innerHTML = `<div class="mb-stats">
      <div><b>${d.prospects.length}</b><small>fiches</small></div><div><b>${cs.filter(c => String(c.at).slice(0, 10) === today).length}</b><small>appels aujourd'hui</small></div>
      <div><b>${n(['qualifie', 'rdvev', 'rdv'])}</b><small>RDV et qualifiés</small></div><div><b>${n(['client', 'paye'])}</b><small>clients</small></div></div>
    <button class="btn primary block" data-act="teamsend" data-id="${esc(id)}">Envoyer des fiches</button>${sendsBlock(u, d.prospects)}
    <div id="mbTrain"></div>
    <div class="list mb-list">${ps.slice(0, 60).map(p => `<div class="mb-row"><span><b>${esc(p.name || '—')}</b><small>${esc(p.domain || '')}${p.city ? ' · ' + esc(p.city) : ''}</small></span>${badge(p.status)}</div>`).join('') || '<div class="empty">Aucune fiche</div>'}</div>
    ${ps.length > 60 ? `<div class="note" style="text-align:center">+ ${ps.length - 60}</div>` : ''}
    <div class="mb-acts">
      ${teamMail && !u.disabled ? `<button class="btn block" data-act="teaminvite" data-id="${esc(id)}">Envoyer une invitation</button>` : ''}
      <button class="btn block" data-act="teamname" data-id="${esc(id)}">Prénom</button>
      <button class="btn block" data-act="teampass" data-id="${esc(id)}" data-email="${esc(u.email)}">Mot de passe</button>
      <button class="btn block" data-act="teamout" data-id="${esc(id)}">Déconnecter de tous ses appareils</button>
      <button class="btn block ${u.disabled ? '' : 'danger'}" data-act="teamstate" data-id="${esc(id)}">${u.disabled ? 'Réactiver le compte' : 'Désactiver le compte'}</button>
    </div>`;
  drawTrain(u);
}
async function teamOut(id) {
  const u = teamUsers.find(x => x.id === id); if (!u || !await NPPrefs.ask(`Déconnecter ${who(u)} de tous ses appareils ?`)) return;
  try { await NPSync.admin.logoutAll(id); toast('Déconnecté partout ✓'); } catch (e) { toast(e.code === 'net' ? 'Hors ligne' : e.message); }
}
async function teamState(id) {
  const u = teamUsers.find(x => x.id === id); if (!u) return;
  const off = !u.disabled; if (off && !await NPPrefs.ask(`Désactiver le compte de ${who(u)} ? Il est déconnecté partout et ne peut plus se connecter.`)) return;
  try { await NPSync.admin.state(id, off); u.disabled = off; toast(off ? 'Compte désactivé' : 'Compte réactivé ✓'); openMember(id); } catch (e) { toast(e.code === 'net' ? 'Hors ligne' : e.message); }
}
function openTeamName(id) {
  const u = teamUsers.find(x => x.id === id); if (!u) return;
  openSheet(`<div class="sh-title">Prénom</div><div class="sh-sub">${esc(u.email)}</div>
    <div class="field"><label for="tnName">Prénom</label><input id="tnName" value="${esc(u.name || '')}" autocomplete="off"></div>
    <div class="err-line" id="tnErr"></div>
    <button class="btn primary block" id="tnSave">Enregistrer</button>
    <button class="btn ghost block" data-close>Annuler</button>`);
  $('#tnSave').onclick = async () => {
    try { const r = await NPSync.admin.rename(id, $('#tnName').value.trim()); u.name = r.name; toast('Prénom enregistré ✓'); openMember(id); }
    catch (e) { $('#tnErr').textContent = e.code === 'net' ? 'Hors ligne' : e.message; }
  };
}
function openTeamAdd() {
  const pw = genPass(), mail = teamMail || NPSync.mailOn;
  openSheet(`<div class="sh-title">Nouveau compte</div>
    <div class="field"><label for="tmName">Prénom</label><input id="tmName" autocomplete="off"></div>
    <div class="field"><label for="tmMail">E-mail</label><input id="tmMail" type="email" autocomplete="off"></div>
    ${mail ? '' : `<div class="field"><label for="tmPass">Mot de passe provisoire</label><input id="tmPass" value="${pw}" autocomplete="new-password"></div>`}
    <div class="err-line" id="tmErr"></div>
    <button class="btn primary block" id="tmSave">${mail ? 'Créer et envoyer l\'invitation' : 'Créer le compte'}</button>
    <button class="btn ghost block" data-close>Annuler</button>`);
  $('#tmSave').onclick = async () => {
    const b = $('#tmSave'); b.disabled = true;
    try {
      const r = await NPSync.admin.create($('#tmMail').value.trim(), mail ? '' : $('#tmPass').value, $('#tmName').value.trim());
      closeSheet(); render();
      toast(!r.invite ? 'Compte créé ✓' : r.invited ? 'Invitation envoyée ✓' : 'Compte créé, e-mail non parti : utilise « Mot de passe »');
    }
    catch (e) { $('#tmErr').textContent = e.code === 'net' ? 'Hors ligne' : e.message; b.disabled = false; }
  };
}
async function teamInvite(id, btn) {
  if (btn) btn.disabled = true;
  try { const r = await NPSync.admin.invite(id); toast('Invitation envoyée à ' + r.sentTo); }
  catch (e) { toast(e.code === 'net' ? 'Hors ligne' : e.message); if (btn) btn.disabled = false; }
}
function openTeamPass(id, email) {
  openSheet(`<div class="sh-title">Nouveau mot de passe</div><div class="sh-sub">${esc(email)}</div>
    <div class="field"><label for="tpPass">Mot de passe provisoire</label><input id="tpPass" value="${genPass()}" autocomplete="new-password"></div>
    <div class="err-line" id="tpErr"></div>
    <button class="btn primary block" id="tpSave">Enregistrer</button>
    <button class="btn ghost block" data-close>Annuler</button>`);
  $('#tpSave').onclick = async () => {
    try { await NPSync.admin.reset(id, $('#tpPass').value); closeSheet(); toast('Mot de passe changé ✓'); }
    catch (e) { $('#tpErr').textContent = e.code === 'net' ? 'Hors ligne' : e.message; }
  };
}

/* ---------- Démarrage ---------- */
(async function init() {
  // Jamais affichée dans le cadre d'un autre site (protection contre le « clic piégé »).
  if (window.top !== window.self) { document.body.innerHTML = ''; try { window.top.location = window.location.href; } catch (e) {} return; }
  const inviteHash = /^#invite=/.test(location.hash) ? location.hash : ''; // lien d'invitation : lu une fois puis retiré de l'adresse
  const qrHash = /^#qr=/.test(location.hash) ? location.href : ''; // QR code d'un ordinateur scanné avec l'appareil photo
  if (window.NPGlobe) { NPGlobe.onPin(selection => Array.isArray(selection) ? openGlobeGroup(selection) : openProspect(selection)); if (geoOn()) useGeo(false); }
  db = await openDB();
  await loadAll();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  // Fiches avec un site et pas encore d'images : lecture en douceur, une à la fois, une fois connecté.
  setTimeout(() => { mediaPrune(); queueSites(S.prospects.filter(x => siteOf(x) && !x.media).slice(0, 40)); }, 8000);
  // Reprise : on revient sur l'écran (et la fiche) quittés il y a moins de 6 h ; sinon l'accueil.
  let last = null; try { last = JSON.parse(localStorage.getItem('np-view') || 'null'); } catch (e) {}
  const recent = last && Date.now() - last.at < 6 * 36e5;
  const hash = location.hash.slice(1);
  const start = TABS.includes(hash) ? hash : (recent && TABS.includes(last.tab) ? last.tab : 'home');
  if (recent && last.tdom) S.todayDomain = last.tdom;
  history.replaceState({ tab: 'home' }, '', '#home');
  S.tab = start;
  if (start !== 'home') history.pushState({ tab: start }, '', '#' + start);
  const boot = $('#boot');
  const callBack = callOut();
  const due = salutDue();
  // Retour à l'écran quitté et à l'appel en cours, une fois dans l'espace.
  if (recent && start === last.tab) afterEnter = () => {
    if (last.y) requestAnimationFrame(() => window.scrollTo(0, last.y));
    let pc = null; try { pc = JSON.parse(localStorage.getItem('np-call') || 'null'); localStorage.removeItem('np-call'); } catch (e) {}
    if (pc && byId(pc.id) && Date.now() - pc.t > 3000 && Date.now() - pc.t < 2 * 36e5) openLog(pc.id, pc.ch || 'sortant', pc.phone, true);
    else if (last.open && byId(last.open)) openProspect(last.open);
  };
  if (isLocked() || enFormation()) { entered = true; wasLocked = isLocked(); document.body.classList.remove('pre-entry'); render(); fadeBoot(boot); } // pas connecté : l'écran de connexion est l'entrée
  else if (callBack || qrHash || !due) { if (boot) boot.remove(); enterApp(null, true); } // retour d'appel, QR ou sortie courte : tout de suite son écran
  else if (window.NPSync && NPSync.protectDue()) { render(); NPSync.protect(() => salut(boot, 'jour', () => enterApp('home'))); afterEnter = null; } // premier démarrage d'un commercial : il protège d'abord son espace
  else if (due === 'retour' || TABS.includes(hash)) { render(); salut(boot, due, () => enterApp()); } // dans la même journée : l'écran qu'il a quitté ; une notification ou un raccourci : l'écran demandé
  else { render(); afterEnter = null; salut(boot, due, () => enterApp('home')); } // première ouverture du jour : l'accueil
  if ('serviceWorker' in navigator) {
    // Appui sur une notification : l'app déjà ouverte va à l'écran concerné.
    navigator.serviceWorker.addEventListener('message', e => { const t = e.data && typeof e.data.goto === 'string' ? e.data.goto.replace('#', '') : ''; if (TABS.includes(t) && !isLocked() && !enFormation() && entered) { S.tab = t; history.pushState({ tab: t }, '', '#' + t); render(); window.scrollTo(0, 0); } });
    // Une nouvelle version prend la main : on recharge une fois pour l'afficher.
    let reloaded = false; const hadCtrl = !!navigator.serviceWorker.controller;
    // Jamais en plein travail : tout de suite si l'espace n'est pas encore ouvert, sinon dès que l'app passe en arrière-plan.
    const reloadNow = () => { if (!reloaded) { reloaded = true; location.reload(); } };
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadCtrl || reloaded) return;
      if (!entered || isLocked()) return reloadNow();
      document.addEventListener('visibilitychange', () => { if (document.hidden) reloadNow(); });
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => { document.addEventListener('visibilitychange', () => { if (!document.hidden) r.update().catch(() => {}); }); }).catch(() => {});
  }
  if (window.NPSync) {
    NPSync.start();
    if (inviteHash && isLocked()) NPSync.inviteFromUrl(inviteHash);
    const qid = qrHash && NPSync.qrIdOf(qrHash); if (qid) setTimeout(() => NPSync.qrConfirm(qid), 600);
  }
})();
