/* Numérika Prospect · préférences d'affichage : thème clair / sombre, langue, icônes.
 * Chargé en premier (avant globe.js, sync.js et app.js). Rien ici ne touche aux données de l'appareil.
 * Langue : l'app est écrite en français ; en anglais, chaque texte affiché est traduit à la volée
 * (dictionnaire exact + quelques modèles avec nombres). Un texte absent du dictionnaire reste en français. */
'use strict';
(function () {
  const LSK = { theme: 'np-theme', lang: 'np-lang' };
  const get = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  const html = document.documentElement;

  /* ---------- Thème ---------- */
  const mq = window.matchMedia ? matchMedia('(prefers-color-scheme: light)') : null;
  function theme() { return get(LSK.theme) || 'dark'; }
  function applyTheme() {
    const t = theme(), light = t === 'light' || (t === 'auto' && mq && mq.matches);
    html.classList.toggle('theme-light', light);
    const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = light ? '#eef3fb' : '#071224';
  }
  if (mq && mq.addEventListener) mq.addEventListener('change', applyTheme);
  applyTheme();

  /* ---------- Icônes (traits fins, 24×24) ---------- */
  const P = {
    filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
    finger: '<path d="M7.5 5.3A8 8 0 0 1 20 12v1.5M4.4 9a8 8 0 0 0-.4 2.5c0 2 .4 3.9 1.2 5.6"/><path d="M8 12a4 4 0 0 1 8 0v1c0 2.8-.6 5.4-1.8 7.6M12 12v1.5c0 3.2-.9 6.1-2.5 8.5M8.2 15.5c-.3 1.6-.9 3.1-1.7 4.4"/>',
    qr: '<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.2"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.2"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.2"/><path d="M14 14h3v3h-3zM20.5 14v.01M17 20.5h3.5V17M14 20.5v.01"/>',
    today: '<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/><circle cx="12" cy="15" r="2.2"/>',
    list: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.6 6.5-5.6s5.9 2 6.5 5.6"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.3 14.7c1.9.8 3 2.6 3.2 5.3"/>',
    who: '<path d="M5.5 3.5h3l1.6 4.2-2 1.3a11 11 0 0 0 6.9 6.9l1.3-2 4.2 1.6v3a2 2 0 0 1-2.2 2A17 17 0 0 1 3.5 5.7a2 2 0 0 1 2-2.2z"/><path d="M15 3.5h5.5V9M20.5 3.5 14.5 9.5"/>',
    stats: '<path d="M3.5 20.5h17"/><rect x="5" y="11" width="3.4" height="7" rx="1"/><rect x="10.3" y="6.5" width="3.4" height="11.5" rx="1"/><rect x="15.6" y="13.5" width="3.4" height="4.5" rx="1"/>',
    data: '<ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v6.5c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8V5.5M4.5 12v6.5c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8V12"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    camera: '<path d="M3.5 8.5a2 2 0 0 1 2-2h2.2l1.5-2.2h5.6l1.5 2.2h2.2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="3.6"/>',
    image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="9.5" r="1.8"/><path d="m20.5 15.5-4.6-4.6L7 19.5"/>',
    pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    edit: '<path d="M11 4.5H6a2 2 0 0 0-2 2V18a2 2 0 0 0 2 2h11.5a2 2 0 0 0 2-2v-5"/><path d="M17.6 3.6a2 2 0 0 1 2.8 2.8L12 14.8l-3.6.8.8-3.6z"/>',
        trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    globeweb: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5z"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeoff: '<path d="M10.6 5.1A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-2.6 3.6M6.6 6.6A17.4 17.4 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6M3 3l18 18M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    wa: '<path d="M20.5 11.7a8.5 8.5 0 0 1-12.6 7.4L3.5 20.5l1.4-4.3a8.5 8.5 0 1 1 15.6-4.5z"/><path d="M9.2 8.3c.1 2.9 2.6 5.5 5.6 5.9l1-1.3 1.8.8-.4 1.6"/>',
    phone: '<path d="M5.5 3.5h3l1.6 4.2-2 1.3a11 11 0 0 0 6.9 6.9l1.3-2 4.2 1.6v3a2 2 0 0 1-2.2 2A17 17 0 0 1 3.5 5.7a2 2 0 0 1 2-2.2z"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.6 6.5-5.6s5.9 2 6.5 5.6"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.3 14.7c1.9.8 3 2.6 3.2 5.3"/>',
    calendar: '<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4M8 14h3"/>',
    bell: '<path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    shield: '<path d="M12 2.8 4.5 5.8v5.5c0 4.6 3.2 8.6 7.5 9.9 4.3-1.3 7.5-5.3 7.5-9.9V5.8z"/><path d="m8.8 12 2.2 2.2 4.3-4.4"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c.8-4.2 4-6.5 8-6.5s7.2 2.3 8 6.5"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.8 1.8-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z"/><circle cx="7.5" cy="11" r="1.2"/><circle cx="10" cy="7" r="1.2"/><circle cx="15" cy="7" r="1.2"/>',
    lang: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3z"/>',
    sync: '<path d="M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20v-4h-4"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M10.8 12.2 19 4M16 7l2.5 2.5M14 9l2 2"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10.5" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    devices: '<rect x="2.5" y="4.5" width="13" height="10" rx="2"/><path d="M5.5 18.5h7"/><rect x="16.5" y="8.5" width="5" height="11" rx="1.4"/>',
    download: '<path d="M12 3.5v11M7 10l5 5 5-5M4.5 20.5h15"/>',
    trash: '<path d="M4 6.5h16M9.5 6.5V4.5h5v2M6.5 6.5l1 14h9l1-14"/>',
    logout: '<path d="M14.5 4.5h4a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-4M10 16.5 5.5 12 10 7.5M5.5 12h10"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
    flame: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.4 2.4-5.4 3.6-8.3.5 1.8 1.6 2.9 2.7 3.3.3-2.6 1.5-5 3.7-6.8-.2 3.1 3 5.6 3 10.2C18.5 18 15.9 21 12 21z"/>'
  };
  const icon = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] || ''}</svg>`;

  /* ---------- Langue ---------- */
  function lang() { return get(LSK.lang) === 'en' ? 'en' : 'fr'; }
  const loc = () => (lang() === 'en' ? 'en-GB' : 'fr-FR');
  const L = (fr, en) => (lang() === 'en' ? en : fr);

  // Dictionnaire français → anglais (textes affichés tels quels).
  const D = window.NP_EN || {};
  // Modèles avec nombres ou noms : [expression, remplacement].
  const R = (window.NP_EN_RX || []).map(([a, b]) => [new RegExp('^' + a + '$'), b]);
  function tr(s) {
    const t = s.trim(); if (!t || !/[A-Za-zÀ-ÿ]/.test(t)) return null;
    const one = x => { if (D[x] !== undefined) return D[x]; for (const [re, rep] of R) if (re.test(x)) return x.replace(re, rep); return undefined; };
    let out = one(t);
    // Texte composé « A · B » : on traduit chaque morceau connu.
    if (out === undefined && t.indexOf(' · ') > 0) { const parts = t.split(' · '), tp = parts.map(x => { const o = one(x.trim()); return o === undefined ? x : o; }); if (tp.some((x, i) => x !== parts[i])) out = tp.join(' · '); }
    if (out === undefined || out === t) return null;
    return s.replace(t, out);
  }
  const ATTRS = ['placeholder', 'aria-label', 'title'];
  function walk(root) {
    if (lang() !== 'en' || !root) return;
    if (root.nodeType === 3) { const v = tr(root.nodeValue); if (v != null) root.nodeValue = v; return; }
    if (root.nodeType !== 1 || root.closest && root.closest('[data-notr]')) return;
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: n => (n.nodeType === 1 && (n.hasAttribute('data-notr') || /^(SCRIPT|STYLE)$/.test(n.tagName)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    const texts = [];
    for (let n = tw.currentNode; n; n = tw.nextNode()) {
      if (n.nodeType === 3) texts.push(n);
      else for (const a of ATTRS) if (n.hasAttribute && n.hasAttribute(a)) { const v = tr(n.getAttribute(a)); if (v != null) n.setAttribute(a, v); }
    }
    texts.forEach(n => { if (n.parentNode && /^(INPUT|TEXTAREA)$/.test(n.parentNode.tagName)) return; const v = tr(n.nodeValue); if (v != null) n.nodeValue = v; });
  }
  let mo = null;
  function startObserver() {
    if (mo || lang() !== 'en' || !window.MutationObserver) return;
    mo = new MutationObserver(list => {
      for (const m of list) {
        if (m.type === 'characterData') { const v = tr(m.target.nodeValue); if (v != null) m.target.nodeValue = v; }
        else m.addedNodes.forEach(walk);
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    walk(document.body);
    document.title = tr(document.title) || document.title;
  }
  function applyLang() {
    html.lang = lang();
    if (document.body) startObserver(); else document.addEventListener('DOMContentLoaded', startObserver);
  }
  applyLang();

  // Le confirm() natif passe aussi par le dictionnaire.
  const nativeConfirm = window.confirm.bind(window);
  window.confirm = msg => nativeConfirm(lang() === 'en' ? (tr(String(msg)) || msg) : msg);
  // Confirmation façon iPhone (remplace la fenêtre du navigateur, qui affiche l'adresse du site).
  const VERBS = /^(Supprimer|Effacer|Retirer|Désactiver|Déconnecter|Te déconnecter|Fusionner|Restaurer|Bloquer|Dispenser)\b/;
  function ask(msg) {
    msg = String(msg); const en = lang() === 'en', txt = en ? (tr(msg) || msg) : msg;
    if (/jsdom/i.test(navigator.userAgent)) return Promise.resolve(nativeConfirm(txt)); // tests automatiques
    return new Promise(done => {
      const m = txt.match(/^([^?]*\?)\s+([\s\S]+)$/) || txt.match(/^([^.]*\.)\s+([\s\S]+)$/), title = m ? m[1] : txt, sub = m ? m[2] : '';
      const v = msg.match(VERBS), final = /définitive/.test(msg), danger = final || (!!v && !/^(Fusionner|Restaurer|Dispenser)/.test(v[1]));
      const okL = en ? 'OK' : v ? (v[1] === 'Te déconnecter' ? 'Déconnecter' : v[1]) : final ? 'Effacer' : /Continuer \?$/.test(msg) ? 'Continuer' : 'OK';
      const box = document.createElement('div'); box.className = 'lpa'; box.setAttribute('role', 'alertdialog');
      const card = document.createElement('div'); card.className = 'lpa-card';
      const b = document.createElement('b'); b.textContent = title; card.appendChild(b);
      if (sub) { const s2 = document.createElement('small'); s2.textContent = sub.replace(/\s*Continuer \?$/, ''); if (s2.textContent) card.appendChild(s2); }
      const row = document.createElement('div'); row.className = 'lpa-btns';
      const no = document.createElement('button'); no.type = 'button'; no.className = 'lpa-no'; no.textContent = en ? 'Cancel' : 'Annuler';
      const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'lpa-ok' + (danger ? ' danger' : ''); ok.textContent = okL;
      row.append(no, ok); card.appendChild(row); box.appendChild(card); document.body.appendChild(box);
      requestAnimationFrame(() => box.classList.add('in')); ok.focus();
      const end = r => { box.remove(); document.removeEventListener('keydown', key); done(r); };
      const key = e => { if (e.key === 'Escape') end(false); };
      document.addEventListener('keydown', key);
      no.onclick = () => end(false); ok.onclick = () => end(true); box.onclick = e => { if (e.target === box) end(false); };
    });
  }

  window.NPPrefs = {
    theme, lang, loc, L, icon, tr, ask,
    setTheme(t) { set(LSK.theme, t); applyTheme(); },
    setLang(l) { set(LSK.lang, l); location.reload(); }
  };
})();
