/* Numérika Prospect · API de synchronisation (Cloudflare Worker + D1).
 * - Comptes : e-mail + mot de passe (PBKDF2-SHA256), jetons de session aléatoires stockés hachés.
 * - Le premier compte créé est l'admin ; ensuite les inscriptions sont fermées (comptes commerciaux : lot 3).
 * - Synchro : chaque fiche / appel / réglage est une ligne ; la plus récente gagne (u = heure du changement),
 *   les suppressions sont douces (la donnée reste en base), un compteur par utilisateur sert de curseur.
 * - Isolation : chaque requête ne lit et n'écrit que les lignes de l'utilisateur du jeton. */

import { acces, allume, formation, adminFormation, suivi, SUIVI } from './formation.js';
import { envoyer, retirer } from './envoi.js';

const PBKDF2_ITER = 100000;          // maximum accepté par Workers
const SESSION_DAYS = 90;
const MAX_ROWS = 300;                // lignes envoyées par requête
const MAX_ROW_BYTES = 64 * 1024;
const PULL_LIMIT = 500;
const MAX_BODY = 2 * 1024 * 1024;
const CODE_MINUTES = 15;
const CODE_TRIES = 5;
const INVITE_HOURS = 72;
let devMail = null;                          // MAIL_DEV=1 (tests en local uniquement) : dernier e-mail « envoyé »

const enc = new TextEncoder();
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randB64u = n => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async s => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations }, key, 256);
  return b64u(bits);
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function cors(req, env) {
  const origin = req.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const h = { 'Vary': 'Origin' };
  if (allowed.includes(origin)) Object.assign(h, {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400'
  });
  return h;
}
const jsonHeaders = (req, env) => ({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(req, env) });
const json = (req, env, status, body) => new Response(JSON.stringify(body), { status, headers: jsonHeaders(req, env) });
const err = (req, env, status, code, message) => json(req, env, status, { error: code, message });

async function readBody(req) {
  const len = +req.headers.get('Content-Length') || 0;
  if (len > MAX_BODY) throw Object.assign(new Error('too_big'), { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BODY) throw Object.assign(new Error('too_big'), { status: 413 });
  try { return JSON.parse(text || '{}'); } catch (e) { throw Object.assign(new Error('bad_json'), { status: 400 }); }
}
const normEmail = e => String(e || '').trim().toLowerCase();
const validEmail = e => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e);

/* ---------- E-mails (Brevo ou Resend, clé en secret Cloudflare, jamais dans le dépôt) ---------- */
// Actif dès que le secret BREVO_API_KEY existe : l'expéditeur est pris dans MAIL_FROM, sinon dans les expéditeurs validés du compte Brevo.
const mailOn = env => env.MAIL_DEV === '1' || !!env.BREVO_API_KEY || !!(env.MAIL_FROM && env.RESEND_API_KEY);
let brevoSender = null, brevoSenderAt = 0, brevoFailAt = 0;
async function senderOf(env) {
  if (env.MAIL_FROM) return env.MAIL_FROM;
  if (brevoSender && Date.now() - brevoSenderAt < 3600e3) return brevoSender;
  const r = await fetch('https://api.brevo.com/v3/senders', { headers: { 'api-key': env.BREVO_API_KEY, Accept: 'application/json' } });
  if (!r.ok) { console.error('senders', r.status); brevoFailAt = Date.now(); throw Object.assign(new Error('mail_failed'), { status: 502 }); }
  const j = await r.json().catch(() => ({}));
  const s = (j.senders || []).find(x => x.active && x.email);
  if (!s) { console.error('senders: aucun expéditeur actif'); brevoFailAt = Date.now(); throw Object.assign(new Error('mail_failed'), { status: 502 }); }
  brevoSender = s.email; brevoSenderAt = Date.now();
  return brevoSender;
}
// Clé valide et expéditeur validé dans Brevo ? Vérifié sans envoyer aucun e-mail (liste des expéditeurs, gardée 1 h ; échec gardé 5 min).
async function mailReady(env) {
  if (!mailOn(env) || env.MAIL_DEV === '1') return mailOn(env);
  if (!env.BREVO_API_KEY) return !!env.MAIL_FROM;
  if (brevoSender && Date.now() - brevoSenderAt < 3600e3) return true;
  if (Date.now() - brevoFailAt < 300e3) return false;
  try { await senderOf(env); return true; } catch (e) { return false; }
}
const appUrl = env => String(env.ALLOWED_ORIGINS || '').split(',')[0].trim() || 'https://numerika-prospect.onrender.com';
async function sendMail(env, to, subject, text) {
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#10172a">${text.split('\n').map(l => l.replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]) || '&nbsp;').join('<br>')}</div>`;
  if (env.MAIL_DEV === '1') { devMail = { to, subject, text }; return; }
  try { await sendMailNow(env, to, subject, text, html); }
  catch (e) { if (e.status) throw e; console.error('mail', e.message); throw Object.assign(new Error('mail_failed'), { status: 502 }); }
}
async function sendMailNow(env, to, subject, text, html) {
  let r;
  if (env.BREVO_API_KEY) {
    r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ sender: { email: await senderOf(env), name: 'Pulse Work' }, to: [{ email: to }], subject, textContent: text, htmlContent: html })
    });
  } else {
    r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `Pulse Work <${env.MAIL_FROM}>`, to: [to], subject, text, html })
    });
  }
  if (!r.ok) { console.error('mail', r.status, (await r.text()).slice(0, 300)); throw Object.assign(new Error('mail_failed'), { status: 502 }); }
}
const MAIL_TXT = {
  verify: c => [`Ton code de confirmation : ${c}`, `Voici le code pour confirmer ton adresse e-mail dans Pulse Work :\n\n${c}\n\nIl expire dans ${CODE_MINUTES} minutes.\nSi tu n'as rien demandé, ignore ce message.`],
  reset: c => [`Code pour changer ton mot de passe : ${c}`, `Quelqu'un (sans doute toi) veut changer le mot de passe de ton compte Pulse Work.\n\nCode : ${c}\n\nIl expire dans ${CODE_MINUTES} minutes.\nSi ce n'est pas toi, ignore ce message : ton mot de passe ne change pas.`],
  login: (c, d) => [`Code de connexion : ${c}`, `Une connexion à ton compte Pulse Work depuis un nouvel appareil est en cours${d ? ` (${d})` : ''}.\n\nCode : ${c}\n\nIl expire dans ${CODE_MINUTES} minutes.\nSi ce n'est pas toi, change ton mot de passe dans l'app (Réglages, Compte).`],
  invite: (c, d, x) => [`Bienvenue dans Pulse Work`, `Bonjour${x.name ? ' ' + x.name : ''},\n\nUn compte Pulse Work vient d'être créé pour toi (${x.email}).\n\nChoisis ton mot de passe ici :\n${x.link}\n\nLe lien expire dans ${INVITE_HOURS} heures. Ensuite, dans l'app : « Mot de passe oublié ? ».`]
};
async function newCode(env, user, purpose, device, opt = {}) {
  const now = Date.now();
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n, MAX(CASE WHEN purpose = ? THEN created_at END) AS last FROM codes WHERE user_id = ? AND created_at > ?').bind(purpose, user.id, now - 3600e3).first();
  if (recent && recent.last && now - recent.last < 40e3) throw Object.assign(new Error('wait'), { status: 429 });
  if (recent && recent.n >= 8) throw Object.assign(new Error('too_many_codes'), { status: 429 });
  const id = randB64u(16);
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  const code = String(n).padStart(6, '0');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM codes WHERE user_id = ? AND purpose = ? AND created_at <= ?').bind(user.id, purpose, now - 3600e3),
    env.DB.prepare('INSERT INTO codes (id, user_id, purpose, code_hash, device, tries, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
      .bind(id, user.id, purpose, await sha256(id + ':' + code), String(device || '').slice(0, 80), now, now + (opt.minutes || CODE_MINUTES) * 60e3)
  ]);
  const [subject, text] = MAIL_TXT[opt.tpl || purpose](code, String(device || '').slice(0, 40), opt.tpl ? opt.make(id, code) : {});
  try { await sendMail(env, user.email, subject, text); }
  catch (e) { await env.DB.prepare('DELETE FROM codes WHERE id = ?').bind(id).run(); throw e; }
  return id;
}
async function useCode(env, id, code, purpose) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{10,40}$/.test(id)) throw Object.assign(new Error('code_expired'), { status: 400 });
  const row = await env.DB.prepare('SELECT * FROM codes WHERE id = ? AND purpose = ?').bind(id, purpose).first();
  if (!row || row.expires_at < Date.now()) { if (row) await env.DB.prepare('DELETE FROM codes WHERE id = ?').bind(id).run(); throw Object.assign(new Error('code_expired'), { status: 400 }); }
  if (row.tries >= CODE_TRIES) { await env.DB.prepare('DELETE FROM codes WHERE id = ?').bind(id).run(); throw Object.assign(new Error('code_locked'), { status: 400 }); }
  const ok = safeEqual(await sha256(id + ':' + String(code || '').replace(/\D/g, '')), row.code_hash);
  if (!ok) {
    await env.DB.prepare('UPDATE codes SET tries = tries + 1 WHERE id = ?').bind(id).run();
    throw Object.assign(new Error('bad_code'), { status: 400, left: CODE_TRIES - row.tries - 1 });
  }
  await env.DB.prepare('DELETE FROM codes WHERE user_id = ? AND purpose = ?').bind(row.user_id, purpose).run();
  return row;
}
const maskEmail = e => { const [a, d] = e.split('@'); return (a.length <= 2 ? a[0] + '•' : a.slice(0, 2) + '•'.repeat(Math.min(6, a.length - 2))) + '@' + d; };

/* ---------- Sessions et mots de passe ---------- */
// Appareils de confiance : identifiant aléatoire gardé par l'app, stocké haché. Un appareil inconnu reçoit un code par e-mail (si l'envoi est actif).
const devOk = d => typeof d === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(d);
const devHash = async (userId, devId) => devOk(devId) ? sha256(userId + ':dev:' + devId) : null;
async function trusted(env, userId, devId) {
  const h = await devHash(userId, devId);
  return !!(h && await env.DB.prepare('SELECT 1 FROM devices WHERE user_id = ? AND dev_hash = ?').bind(userId, h).first());
}
const seenDev = new Set();
async function trustDevice(env, userId, devId, tokenHash) {
  const h = await devHash(userId, devId); if (!h) return;
  const k = userId + h + (tokenHash || ''); if (seenDev.has(k)) return;
  const st = [env.DB.prepare('INSERT OR IGNORE INTO devices (user_id, dev_hash, created_at) VALUES (?, ?, ?)').bind(userId, h, Date.now())];
  if (tokenHash) st.push(env.DB.prepare('UPDATE sessions SET dev_hash = ? WHERE token_hash = ? AND dev_hash IS NULL').bind(h, tokenHash));
  await env.DB.batch(st); seenDev.add(k);
}
async function forgetDevices(env, userId, keepDevId) {
  const keep = await devHash(userId, keepDevId); seenDev.clear();
  await env.DB.prepare('DELETE FROM devices WHERE user_id = ? AND dev_hash IS NOT ?').bind(userId, keep).run();
}
async function newSession(env, userId, device, devId) {
  if (await env.DB.prepare('SELECT disabled FROM users WHERE id = ?').bind(userId).first('disabled')) throw Object.assign(new Error('disabled'), { status: 403 });
  const token = randB64u(32);
  const now = Date.now(), exp = now + SESSION_DAYS * 864e5, th = await sha256(token);
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, device, created_at, expires_at, last_seen, dev_hash) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(th, userId, String(device || '').slice(0, 80), new Date().toISOString(), exp, now, await devHash(userId, devId)).run();
  await trustDevice(env, userId, devId);
  return { token, expiresAt: exp };
}
async function hashPassword(password) {
  const salt = randB64u(16);
  return { salt, hash: await pbkdf2(password, salt, PBKDF2_ITER) };
}
const checkPasswordRules = p => typeof p === 'string' && p.length >= 8 && p.length <= 200;
const pub = u => ({ id: u.id, email: u.email, role: u.role, emailVerified: !!u.email_verified, twoStep: !!u.two_step });
const moi = async (env, u) => ({ ...pub(u), access: await acces(env, u) }); // v35 : l'accès (ouvert, formation, bloque) est décidé ici, jamais sur le téléphone

async function auth(req, env) {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,})$/.exec(req.headers.get('Authorization') || '');
  if (!m) return null;
  const th = await sha256(m[1]);
  const row = await env.DB.prepare(`SELECT s.user_id, s.expires_at, s.last_seen, s.dev_hash, u.id, u.email, u.role, u.email_verified, u.two_step, u.disabled, u.access, u.pk_required, u.pass_hash, u.salt, u.iterations
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).bind(th).first();
  if (!row || row.disabled) return null;
  const now = Date.now();
  if (row.expires_at < now) { await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(th).run(); return null; }
  // Session glissante : prolongée et « vue » au plus une fois par heure.
  if (now - (row.last_seen || 0) > 3600e3) await env.DB.prepare('UPDATE sessions SET expires_at = ?, last_seen = ? WHERE token_hash = ?').bind(now + SESSION_DAYS * 864e5, now, th).run();
  return { ...row, tokenHash: th };
}

async function signup(req, env) {
  const b = await readBody(req);
  const email = normEmail(b.email), password = String(b.password || '');
  if (!validEmail(email)) return err(req, env, 400, 'email', 'Adresse e-mail invalide.');
  if (!checkPasswordRules(password)) return err(req, env, 400, 'password', 'Le mot de passe doit faire au moins 8 caractères.');
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first('n');
  if (count > 0) return err(req, env, 403, 'closed', "Les inscriptions sont fermées. Seul l'administrateur peut créer des comptes.");
  const id = crypto.randomUUID(), { salt, hash } = await hashPassword(password);
  try {
    // INSERT conditionnel : si deux inscriptions arrivent en même temps, une seule passe.
    const r = await env.DB.prepare(`INSERT INTO users (id, email, pass_hash, salt, iterations, role, seq, created_at)
      SELECT ?, ?, ?, ?, ?, 'admin', 0, ? WHERE NOT EXISTS (SELECT 1 FROM users)`)
      .bind(id, email, hash, salt, PBKDF2_ITER, new Date().toISOString()).run();
    if (!r.meta.changes) return err(req, env, 403, 'closed', "Les inscriptions sont fermées. Seul l'administrateur peut créer des comptes.");
  } catch (e) { return err(req, env, 409, 'exists', 'Ce compte existe déjà.'); }
  const s = await newSession(env, id, b.device, b.devId);
  const user = { id, email, role: 'admin', email_verified: 0, two_step: 1 };
  let verifyTicket = null;
  if (mailOn(env)) { try { verifyTicket = await newCode(env, user, 'verify', b.device); } catch (e) { console.error('verify mail', e.message); } }
  return json(req, env, 200, { user: pub(user), ...s, verifyTicket });
}

async function login(req, env) {
  const b = await readBody(req);
  const email = normEmail(b.email), password = String(b.password || '');
  const att = await env.DB.prepare('SELECT fails, locked_until FROM login_attempts WHERE email = ?').bind(email).first();
  if (att && att.locked_until > Date.now()) return err(req, env, 429, 'locked', "Trop d'essais. Réessaie dans 15 minutes, ou utilise « Mot de passe oublié ».");
  const u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  const hash = await pbkdf2(password, u ? u.salt : 'x-no-user', u ? u.iterations : PBKDF2_ITER);
  if (!u || !safeEqual(hash, u.pass_hash)) {
    const fails = (att ? att.fails : 0) + 1;
    const locked = fails >= 10 ? Date.now() + 15 * 60e3 : 0;
    await env.DB.prepare(`INSERT INTO login_attempts (email, fails, locked_until) VALUES (?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET fails = excluded.fails, locked_until = excluded.locked_until`).bind(email, locked ? 0 : fails, locked).run();
    return err(req, env, 401, 'bad_credentials', 'E-mail ou mot de passe incorrect.');
  }
  if (att) await env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(email).run();
  if (u.disabled) return err(req, env, 403, 'disabled', ERRMSG.disabled);
  if (mailOn(env) && u.email_verified && u.two_step && !(await trusted(env, u.id, b.devId))) {
    let ticket = null;
    try { ticket = await newCode(env, u, 'login', b.device); }
    catch (e) { if (e.status === 429) throw e; console.error('login code mail', e.message); } // envoi en panne : on ne bloque pas le compte
    if (ticket) return json(req, env, 200, { needCode: true, ticket, sentTo: maskEmail(u.email) });
  }
  const s = await newSession(env, u.id, b.device, b.devId);
  return json(req, env, 200, { user: await moi(env, u), ...s });
}

async function loginCode(req, env) {
  const b = await readBody(req);
  const row = await useCode(env, b.ticket, b.code, 'login');
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.user_id).first();
  if (!u) return err(req, env, 400, 'code_expired', 'Code expiré.');
  const s = await newSession(env, u.id, b.device || row.device, b.devId);
  return json(req, env, 200, { user: await moi(env, u), ...s });
}

async function forgot(req, env) {
  if (!mailOn(env)) return err(req, env, 503, 'mail_off', "L'envoi d'e-mails n'est pas encore activé.");
  const b = await readBody(req);
  const email = normEmail(b.email);
  if (!validEmail(email)) return err(req, env, 400, 'email', 'Adresse e-mail invalide.');
  const u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  // Même réponse que le compte existe ou non (on ne révèle pas quelles adresses ont un compte).
  const ticket = u ? await newCode(env, u, 'reset', b.device) : randB64u(16);
  return json(req, env, 200, { ok: true, ticket, sentTo: maskEmail(email) });
}

async function resetPassword(req, env) {
  const b = await readBody(req);
  if (!checkPasswordRules(String(b.password || ''))) return err(req, env, 400, 'password', 'Le mot de passe doit faire au moins 8 caractères.');
  let ticket = b.ticket;
  if (!ticket && b.email) { // code saisi avec l'e-mail (code de déblocage remis à la main)
    const u0 = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(normEmail(b.email)).first();
    const c0 = u0 && await env.DB.prepare("SELECT id FROM codes WHERE user_id = ? AND purpose = 'reset' AND expires_at > ? ORDER BY created_at DESC LIMIT 1").bind(u0.id, Date.now()).first();
    ticket = c0 ? c0.id : randB64u(16);
  }
  const row = await useCode(env, ticket, b.code, 'reset');
  const { salt, hash } = await hashPassword(String(b.password));
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.user_id).first();
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ?, iterations = ?, email_verified = 1 WHERE id = ?').bind(hash, salt, PBKDF2_ITER, row.user_id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.user_id),
    env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(u.email)
  ]);
  await forgetDevices(env, row.user_id, null);
  const s = await newSession(env, row.user_id, b.device || row.device, b.devId);
  return json(req, env, 200, { user: await moi(env, { ...u, email_verified: 1 }), ...s });
}

async function changePassword(req, env, user) {
  const b = await readBody(req);
  const password = String(b.password || ''), current = b.current == null ? '' : String(b.current);
  if (!checkPasswordRules(password)) return err(req, env, 400, 'password', 'Le nouveau mot de passe doit faire au moins 8 caractères.');
  if (current) {
    if (!safeEqual(await pbkdf2(current, user.salt, user.iterations), user.pass_hash)) return err(req, env, 401, 'bad_current', 'Mot de passe actuel incorrect.');
  } else if (mailOn(env)) {
    return err(req, env, 400, 'need_current', 'Indique ton mot de passe actuel, ou utilise « Mot de passe oublié » pour recevoir un code.');
  } // Sans envoi d'e-mails : l'appareil déjà connecté suffit (seul moyen de récupérer le compte).
  const { salt, hash } = await hashPassword(password);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ?, iterations = ? WHERE id = ?').bind(hash, salt, PBKDF2_ITER, user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').bind(user.id, user.tokenHash),
    env.DB.prepare('DELETE FROM devices WHERE user_id = ? AND dev_hash IS NOT ?').bind(user.id, user.dev_hash || null),
    env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(user.email)
  ]);
  seenDev.clear();
  return json(req, env, 200, { ok: true });
}

async function sync(req, env, user) {
  const b = await readBody(req);
  // L'appareil dit à quel compte appartiennent ses données : jamais d'envoi vers un autre compte.
  if (b.owner != null && b.owner !== user.id) return err(req, env, 409, 'owner', 'Ces données appartiennent à un autre compte.');
  if (b.devId && !user.dev_hash) { try { await trustDevice(env, user.id, b.devId, user.tokenHash); } catch (e) { console.error('device', e.message); } }
  const changes = Array.isArray(b.changes) ? b.changes : [];
  if (changes.length > MAX_ROWS) return err(req, env, 413, 'too_many', 'Trop de changements en une fois.');
  let applied = 0;
  if (changes.length) {
    const stmts = [], evs = [];
    // v34 : RDV, qualifiés et clients d'un commercial notés à leur RÉCEPTION (un appel gardé hors connexion prévient quand même).
    const evIns = env.DB.prepare('INSERT OR IGNORE INTO team_events (user_id, call_id, recv) VALUES (?, ?, ?)');
    const evFrom = new Date(Date.now() - TEAM_EV_DAYS * 864e5).toISOString().slice(0, 10); // une vieille sauvegarde restaurée ne prévient pas
    const bump = env.DB.prepare('UPDATE users SET seq = seq + 1 WHERE id = ?').bind(user.id);
    const ups = env.DB.prepare(`INSERT INTO records (user_id, kind, id, data, u, deleted, seq)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, (SELECT seq FROM users WHERE id = ?1))
      ON CONFLICT(user_id, kind, id) DO UPDATE SET
        data = COALESCE(excluded.data, records.data), u = excluded.u, deleted = excluded.deleted, seq = excluded.seq
      WHERE excluded.u >= records.u`);
    for (const c of changes) {
      const kind = c && c.kind, id = c && c.id, u = Number(c && c.u);
      if (!['p', 'c', 'm'].includes(kind) || typeof id !== 'string' || !id || id.length > 200 || !Number.isFinite(u)) return err(req, env, 400, 'bad_row', 'Ligne invalide.');
      const deleted = c.deleted ? 1 : 0;
      const data = deleted || c.data == null ? null : JSON.stringify(c.data);
      if (data && data.length > MAX_ROW_BYTES) return err(req, env, 413, 'row_too_big', 'Une fiche est trop grosse.');
      stmts.push(bump, ups.bind(user.id, kind, id, data, Math.round(u), deleted));
      if (kind === 'c' && data && user.role !== 'admin' && TEAM_OUT[c.data.outcome] && String(c.data.at || '') >= evFrom) evs.push(evIns.bind(user.id, id, Date.now()));
    }
    // Un lot D1 est une transaction : chaque ligne reçoit un numéro de version unique et croissant.
    // Les événements partent dans le même lot ; s'ils posent problème, les fiches et les appels passent sans eux.
    let res;
    try { res = await env.DB.batch(stmts.concat(evs)); } catch (e) { if (!evs.length) throw e; console.error('team_events', e.message); res = await env.DB.batch(stmts); }
    for (let i = 1; i < stmts.length; i += 2) applied += res[i].meta.changes || 0;
  }
  const since = Math.max(0, Math.floor(Number(b.since) || 0));
  const { results } = await env.DB.prepare('SELECT kind, id, data, u, deleted, seq FROM records WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?')
    .bind(user.id, since, PULL_LIMIT + 1).all();
  const more = results.length > PULL_LIMIT;
  const rows = results.slice(0, PULL_LIMIT).map(r => ({ kind: r.kind, id: r.id, u: r.u, deleted: !!r.deleted, seq: r.seq, data: r.data && !r.deleted ? JSON.parse(r.data) : null }));
  const cursor = rows.length ? rows[rows.length - 1].seq : since;
  return json(req, env, 200, { applied, rows, cursor, more });
}

/* ---------- Administration : comptes de l'équipe et scoring collectif (administrateur seulement) ---------- */
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const nameOf = d => { try { const v = JSON.parse(d || 'null'); return v && typeof v.value === 'string' ? v.value : ''; } catch (e) { return ''; } };
async function adminUsers(req, env) {
  const { results } = await env.DB.prepare(`SELECT u.id, u.email, u.role, u.created_at, u.disabled, u.pk_required, (SELECT COUNT(*) FROM passkeys k WHERE k.user_id = u.id) AS pkn,
      (SELECT data FROM records r WHERE r.user_id = u.id AND r.kind = 'm' AND r.id = 'userName' AND r.deleted = 0) AS nm,
      (SELECT MAX(last_seen) FROM sessions s WHERE s.user_id = u.id) AS seen, ${SUIVI}
    FROM users u LEFT JOIN training_progress t ON t.user_id = u.id ORDER BY u.created_at`).all();
  return json(req, env, 200, { mail: mailOn(env), formation: await allume(env), users: results.map(r => ({ id: r.id, email: r.email, role: r.role, createdAt: r.created_at, name: nameOf(r.nm), lastSeen: r.seen || null, disabled: !!r.disabled, passkeys: r.pkn || 0, f: suivi(r) })) });
}
async function adminCreate(req, env) {
  const b = await readBody(req);
  const email = normEmail(b.email), name = String(b.name || '').trim().slice(0, 60);
  const invite = mailOn(env) && !b.password; // avec l'envoi d'e-mails : la personne choisit elle-même son mot de passe
  const password = invite ? randB64u(24) : String(b.password || '');
  if (!validEmail(email)) return err(req, env, 400, 'email', 'Adresse e-mail invalide.');
  if (!checkPasswordRules(password)) return err(req, env, 400, 'password', 'Le mot de passe doit faire au moins 8 caractères.');
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) return err(req, env, 409, 'exists', 'Ce compte existe déjà.');
  const id = crypto.randomUUID(), { salt, hash } = await hashPassword(password), now = Date.now();
  // v35 : quand la formation est en service, un nouveau commercial commence par elle ; son accès s'ouvre seul après le petit test.
  const f = (await allume(env)) ? 1 : 0;
  const stmts = [env.DB.prepare(`INSERT INTO users (id, email, pass_hash, salt, iterations, role, seq, created_at, access, must_train, must_test) VALUES (?, ?, ?, ?, ?, 'member', ?, ?, ?, ?, ?)`)
    .bind(id, email, hash, salt, PBKDF2_ITER, name ? 1 : 0, new Date().toISOString(), f ? 'formation' : 'ouvert', f, f)];
  if (name) stmts.push(env.DB.prepare(`INSERT INTO records (user_id, kind, id, data, u, deleted, seq) VALUES (?, 'm', 'userName', ?, ?, 0, 1)`).bind(id, JSON.stringify({ value: name }), now));
  try { await env.DB.batch(stmts); } catch (e) { return err(req, env, 409, 'exists', 'Ce compte existe déjà.'); }
  let invited = false;
  if (invite) { try { await sendInvite(env, { id, email }, name); invited = true; } catch (e) { console.error('invite mail', e.message); } }
  return json(req, env, 200, { user: { id, email, role: 'member', name }, invite, invited });
}
async function sendInvite(env, u, name) {
  return newCode(env, u, 'reset', 'invitation', { minutes: INVITE_HOURS * 60, tpl: 'invite',
    make: (t, c) => ({ name, email: u.email, link: `${appUrl(env)}/#invite=${t}.${c}&e=${encodeURIComponent(u.email)}` }) });
}
async function adminInvite(req, env) {
  if (!mailOn(env)) return err(req, env, 503, 'mail_off', "L'envoi d'e-mails n'est pas encore activé.");
  const b = await readBody(req);
  const u = await env.DB.prepare('SELECT id, email, role FROM users WHERE id = ?').bind(String(b.id || '')).first();
  if (!u || u.role === 'admin') return err(req, env, 404, 'not_found', 'Compte introuvable.');
  const nm = await env.DB.prepare("SELECT data FROM records WHERE user_id = ? AND kind = 'm' AND id = 'userName' AND deleted = 0").bind(u.id).first('data');
  try { await sendInvite(env, u, nameOf(nm)); }
  catch (e) { if (e.status === 429) return err(req, env, 429, 'wait', 'Patiente un peu avant de renvoyer.'); return err(req, env, 502, 'mail_failed', "L'e-mail n'a pas pu partir."); }
  return json(req, env, 200, { ok: true, sentTo: maskEmail(u.email) });
}
async function adminReset(req, env, admin) {
  const b = await readBody(req), password = String(b.password || '');
  const u = await env.DB.prepare('SELECT id, role FROM users WHERE id = ?').bind(String(b.id || '')).first();
  if (!u || u.role === 'admin' || u.id === admin.id) return err(req, env, 404, 'not_found', 'Compte introuvable.');
  if (!checkPasswordRules(password)) return err(req, env, 400, 'password', 'Le mot de passe doit faire au moins 8 caractères.');
  const { salt, hash } = await hashPassword(password);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ?, iterations = ? WHERE id = ?').bind(hash, salt, PBKDF2_ITER, u.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id),
    env.DB.prepare('DELETE FROM devices WHERE user_id = ?').bind(u.id)]);
  seenDev.clear();
  return json(req, env, 200, { ok: true });
}
async function memberOf(env, id) {
  const u = await env.DB.prepare('SELECT id, email, role FROM users WHERE id = ?').bind(String(id || '')).first();
  return u && u.role !== 'admin' ? u : null;
}
async function adminState(req, env) {
  const b = await readBody(req), u = await memberOf(env, b.id);
  if (!u) return err(req, env, 404, 'not_found', 'Compte introuvable.');
  const st = [env.DB.prepare('UPDATE users SET disabled = ? WHERE id = ?').bind(b.disabled ? 1 : 0, u.id)];
  if (b.disabled) st.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id), env.DB.prepare('DELETE FROM devices WHERE user_id = ?').bind(u.id));
  await env.DB.batch(st); seenDev.clear();
  return json(req, env, 200, { ok: true, disabled: !!b.disabled });
}
async function adminLogout(req, env) {
  const b = await readBody(req), u = await memberOf(env, b.id);
  if (!u) return err(req, env, 404, 'not_found', 'Compte introuvable.');
  await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id), env.DB.prepare('DELETE FROM devices WHERE user_id = ?').bind(u.id)]);
  seenDev.clear();
  return json(req, env, 200, { ok: true });
}
// v29 : l'administrateur supprime le compte d'un commercial (jamais un administrateur, jamais lui-même).
async function adminRemove(req, env, me) {
  const b = await readBody(req), u = await memberOf(env, b.id);
  if (!u || u.id === me.id) return err(req, env, 404, 'not_found', 'Compte introuvable.');
  await env.DB.batch(['records', 'codes', 'sessions', 'devices', 'passkeys', 'push_subs', 'notif_log', 'team_events', 'training_progress', 'training_attempts', 'admin_log'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(u.id))
    .concat([env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(u.email), env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u.id)]));
  seenDev.clear();
  return json(req, env, 200, { ok: true });
}
async function adminName(req, env) {
  const b = await readBody(req), u = await memberOf(env, b.id), name = String(b.name || '').trim().slice(0, 60);
  if (!u) return err(req, env, 404, 'not_found', 'Compte introuvable.');
  if (!name) return err(req, env, 400, 'name', 'Indique un prénom.');
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET seq = seq + 1 WHERE id = ?').bind(u.id),
    env.DB.prepare(`INSERT INTO records (user_id, kind, id, data, u, deleted, seq) VALUES (?1, 'm', 'userName', ?2, ?3, 0, (SELECT seq FROM users WHERE id = ?1))
      ON CONFLICT(user_id, kind, id) DO UPDATE SET data = excluded.data, u = excluded.u, deleted = 0, seq = excluded.seq`).bind(u.id, JSON.stringify({ value: name }), Date.now())]);
  return json(req, env, 200, { ok: true, name });
}
// Lecture seule : fiches et journal d'un commercial, pour l'administrateur.
async function adminData(req, env, url) {
  const u = await memberOf(env, url.searchParams.get('id'));
  if (!u) return err(req, env, 404, 'not_found', 'Compte introuvable.');
  const { results } = await env.DB.prepare("SELECT kind, data FROM records WHERE user_id = ? AND deleted = 0 AND kind IN ('p', 'c')").bind(u.id).all();
  // v34 : le JSON gardé en base est déjà valide ; le relire puis le réécrire coûtait trop de calcul sur un gros historique.
  const raw = k => results.filter(r => r.kind === k && r.data && r.data !== 'null').map(r => r.data).join(',');
  return new Response(`{"prospects":[${raw('p')}],"calls":[${raw('c')}]}`, { status: 200, headers: jsonHeaders(req, env) });
}
async function adminScoring(req, env, url) {
  const from = url.searchParams.get('from') || '', to = url.searchParams.get('to') || '';
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to) return err(req, env, 400, 'range', 'Période invalide.');
  const { results: users } = await env.DB.prepare(`SELECT u.id, u.email, u.role, (SELECT data FROM records r WHERE r.user_id = u.id AND r.kind = 'm' AND r.id = 'userName' AND r.deleted = 0) AS nm FROM users u ORDER BY u.created_at`).all();
  if (!users.length) return json(req, env, 200, { from, to, rows: [] });
  // v34 : la base compte elle-même, et seulement les appels de la période (avant : tout l'historique relu à chaque affichage).
  const calls = env.DB.prepare(`SELECT COALESCE(SUM(k), 0) AS calls, COUNT(DISTINCT CASE WHEN k THEN pid END) AS treated,
      COUNT(DISTINCT CASE WHEN k AND o NOT IN ('pasrepondu', 'invalide') THEN pid END) AS reached, COUNT(DISTINCT CASE WHEN o = 'qualifie' THEN pid END) AS qual,
      COUNT(DISTINCT CASE WHEN o = 'rdvev' THEN pid END) AS rdvev, COUNT(DISTINCT CASE WHEN o = 'rdv' THEN pid END) AS rdv,
      COUNT(DISTINCT CASE WHEN o IN ('client', 'paye') THEN pid END) AS clients, COUNT(DISTINCT CASE WHEN o = 'pasrepondu' THEN pid END) AS noanswer
    FROM (SELECT COALESCE(json_extract(data, '$.prospectId'), '') AS pid, COALESCE(json_extract(data, '$.outcome'), '') NOT IN ('note', 'statut') AS k,
        CASE WHEN json_extract(data, '$.outcome') <> 'statut' THEN json_extract(data, '$.outcome') WHEN json_extract(data, '$.status') = 'pasjoint' THEN 'pasrepondu' ELSE COALESCE(json_extract(data, '$.status'), '') END AS o
      FROM records WHERE user_id = ?1 AND kind = 'c' AND deleted = 0 AND json_extract(data, '$.at') >= ?2 AND json_extract(data, '$.at') < ?3)`);
  const sales = env.DB.prepare(`SELECT json_extract(data, '$.sales') AS s FROM records WHERE user_id = ? AND kind = 'p' AND deleted = 0 AND json_array_length(data, '$.sales') > 0`);
  const res = await env.DB.batch(users.flatMap(u => [calls.bind(u.id, from, to + 'Z'), sales.bind(u.id)]));
  const rows = users.map((u, i) => {
    const r = { id: u.id, email: u.email, role: u.role, name: nameOf(u.nm), ...res[i * 2].results[0], ca: 0, paid: 0 };
    for (const x of res[i * 2 + 1].results) {
      let l; try { l = JSON.parse(x.s); } catch (e) { continue; }
      for (const sl of (Array.isArray(l) ? l : [])) {
        const day = String((sl && sl.at) || '').slice(0, 10); if (day < from || day > to) continue;
        r.ca += Math.max(0, Number(sl.amount) || 0); r.paid += Math.max(0, Math.min(Number(sl.paid) || 0, Number(sl.amount) || 0));
      }
    }
    return r;
  });
  return json(req, env, 200, { from, to, rows });
}

async function status(req, env, user) {
  // v34 : ces deux nombres ne servent qu'à l'administrateur (réunir un appareil et le compte) ; inutile de parcourir l'historique d'un commercial à chaque ouverture.
  const r = user.role === 'admin' ? await env.DB.prepare("SELECT SUM(kind = 'p' AND deleted = 0) AS prospects, SUM(kind = 'c' AND deleted = 0) AS calls FROM records WHERE user_id = ?").bind(user.id).first() : {};
  const pk = await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').bind(user.id).first('n');
  return json(req, env, 200, { user: await moi(env, user), prospects: r.prospects || 0, calls: r.calls || 0, mail: mailOn(env), traffic: !!env.TOMTOM_API_KEY, passkeys: pk || 0 });
}

/* ---------- Clés d'accès (empreinte / visage, WebAuthn) et connexion du PC par QR code ---------- */
const fromB64u = s => { s = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
const okB64u = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && /^[A-Za-z0-9_-]+$/.test(s);
const sha256Raw = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const PK_MINUTES = 5;
// L'origine de la page doit être l'app autorisée ; l'identifiant du site (rpId) est son nom d'hôte.
function rpOf(env, origin) {
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return null;
  try { return new URL(origin).hostname; } catch (e) { return null; }
}
async function newChallenge(env, userId, kind) {
  const id = randB64u(16), challenge = randB64u(32), now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO challenges (id, user_id, kind, challenge, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, userId, kind, challenge, now, now + PK_MINUTES * 60e3)]);
  return { id, challenge };
}
async function takeChallenge(env, id, kind) {
  if (!okB64u(id, 40)) throw Object.assign(new Error('pk_expired'), { status: 400 });
  const row = await env.DB.prepare('SELECT * FROM challenges WHERE id = ? AND kind = ?').bind(id, kind).first();
  await env.DB.prepare('DELETE FROM challenges WHERE id = ?').bind(id).run();
  if (!row || row.expires_at < Date.now()) throw Object.assign(new Error('pk_expired'), { status: 400 });
  return row;
}
// Vérifie clientDataJSON (type, défi, origine) et authenticatorData (site, présence et vérification de la personne).
async function checkCeremony(env, row, type, b64cd, b64ad) {
  if (!okB64u(b64cd, 4000) || !okB64u(b64ad, 4000)) throw Object.assign(new Error('pk_bad'), { status: 400 });
  const cdBytes = fromB64u(b64cd), ad = fromB64u(b64ad);
  let cd; try { cd = JSON.parse(new TextDecoder().decode(cdBytes)); } catch (e) { throw Object.assign(new Error('pk_bad'), { status: 400 }); }
  if (cd.type !== type || cd.challenge !== row.challenge) throw Object.assign(new Error('pk_bad'), { status: 400 });
  const rpId = rpOf(env, cd.origin);
  if (!rpId || ad.length < 37) throw Object.assign(new Error('pk_bad'), { status: 400 });
  if (!sameBytes(ad.slice(0, 32), await sha256Raw(enc.encode(rpId)))) throw Object.assign(new Error('pk_bad'), { status: 400 });
  const flags = ad[32];
  if (!(flags & 1) || !(flags & 4)) throw Object.assign(new Error('pk_bad'), { status: 400 }); // présence + empreinte/visage/code de l'appareil
  const counter = ((ad[33] << 24) >>> 0) + (ad[34] << 16) + (ad[35] << 8) + ad[36];
  return { cdBytes, ad, flags, counter };
}
// Signature ECDSA au format DER → format brut r||s attendu par WebCrypto.
function derToRaw(der) {
  let i = 2; if (der[1] & 0x80) i = 2 + (der[1] & 0x7f);
  const part = () => { if (der[i++] !== 2) throw new Error('der'); const n = der[i++]; let v = der.slice(i, i + n); i += n; while (v.length > 32 && v[0] === 0) v = v.slice(1); const o = new Uint8Array(32); o.set(v, 32 - v.length); return o; };
  const r = part(), s = part(), out = new Uint8Array(64); out.set(r); out.set(s, 32); return out;
}
async function pkRegStart(req, env, user) {
  const { results } = await env.DB.prepare('SELECT id FROM passkeys WHERE user_id = ?').bind(user.id).all();
  const c = await newChallenge(env, user.id, 'reg');
  return json(req, env, 200, { id: c.id, challenge: c.challenge, userId: b64u(enc.encode(user.id)), email: user.email, exclude: results.map(r => r.id) });
}
async function pkRegFinish(req, env, user) {
  const b = await readBody(req);
  const row = await takeChallenge(env, b.id, 'reg');
  if (row.user_id !== user.id) throw Object.assign(new Error('pk_expired'), { status: 400 });
  const { ad, flags, counter } = await checkCeremony(env, row, 'webauthn.create', b.clientDataJSON, b.authenticatorData);
  if (!(flags & 64) || ad.length < 55) throw Object.assign(new Error('pk_bad'), { status: 400 });
  const idLen = (ad[53] << 8) + ad[54], credId = ad.slice(55, 55 + idLen);
  if (!okB64u(b.rawId, 400) || !sameBytes(credId, fromB64u(b.rawId))) throw Object.assign(new Error('pk_bad'), { status: 400 });
  const alg = Number(b.alg);
  if (![-7, -257].includes(alg) || !okB64u(b.publicKey, 1200)) throw Object.assign(new Error('pk_unsupported'), { status: 400 });
  try { await crypto.subtle.importKey('spki', fromB64u(b.publicKey), alg === -7 ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']); }
  catch (e) { throw Object.assign(new Error('pk_unsupported'), { status: 400 }); }
  const name = String(b.name || '').slice(0, 60) || 'Appareil';
  try { await env.DB.prepare('INSERT INTO passkeys (id, user_id, pubkey, alg, counter, name, created_at, last_used) VALUES (?, ?, ?, ?, ?, ?, ?, 0)').bind(b.rawId, user.id, b.publicKey, alg, counter, name, Date.now()).run(); }
  catch (e) { return err(req, env, 409, 'pk_exists', 'Cet appareil est déjà enregistré.'); }
  return json(req, env, 200, { ok: true });
}
async function pkLoginStart(req, env) {
  const c = await newChallenge(env, null, 'auth');
  return json(req, env, 200, { id: c.id, challenge: c.challenge });
}
async function pkLoginFinish(req, env) {
  const b = await readBody(req);
  const row = await takeChallenge(env, b.id, 'auth');
  if (!okB64u(b.rawId, 400) || !okB64u(b.signature, 1200)) return err(req, env, 400, 'pk_bad', ERRMSG.pk_bad);
  const pk = await env.DB.prepare('SELECT * FROM passkeys WHERE id = ?').bind(b.rawId).first();
  if (!pk) return err(req, env, 401, 'pk_unknown', ERRMSG.pk_unknown);
  const { cdBytes, ad, counter } = await checkCeremony(env, row, 'webauthn.get', b.clientDataJSON, b.authenticatorData);
  const signed = new Uint8Array(ad.length + 32); signed.set(ad); signed.set(await sha256Raw(cdBytes), ad.length);
  let ok = false;
  try {
    const es = pk.alg === -7;
    const key = await crypto.subtle.importKey('spki', fromB64u(pk.pubkey), es ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const sig = es ? derToRaw(fromB64u(b.signature)) : fromB64u(b.signature);
    ok = await crypto.subtle.verify(es ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5', key, sig, signed);
  } catch (e) { ok = false; }
  if (!ok) return err(req, env, 401, 'pk_bad', ERRMSG.pk_bad);
  if ((counter || pk.counter) && counter <= pk.counter) return err(req, env, 401, 'pk_bad', ERRMSG.pk_bad); // clé copiée
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(pk.user_id).first();
  if (!u) return err(req, env, 401, 'pk_unknown', ERRMSG.pk_unknown);
  if (u.disabled) return err(req, env, 403, 'disabled', ERRMSG.disabled);
  await env.DB.prepare('UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?').bind(counter, Date.now(), pk.id).run();
  const s = await newSession(env, u.id, b.device, b.devId);
  return json(req, env, 200, { user: await moi(env, u), ...s });
}
async function pkList(req, env, user) {
  // La clé publique n'est pas un secret : l'appareil s'en sert pour vérifier son déverrouillage par empreinte, même hors ligne.
  const { results } = await env.DB.prepare('SELECT id, name, pubkey, alg, created_at, last_used FROM passkeys WHERE user_id = ? ORDER BY created_at').bind(user.id).all();
  return json(req, env, 200, { passkeys: results.map(r => ({ id: r.id, name: r.name, publicKey: r.pubkey, alg: r.alg, createdAt: r.created_at, lastUsed: r.last_used || 0 })) });
}
// Déverrouillage de l'app par mot de passe (secours de l'empreinte) : vérifie sans créer de session ; 10 erreurs = 15 min d'attente.
/* ---------- v28 : images publiques du site de l'entreprise (logo et photos) pour la fiche contact ---------- */
const MEDIA_HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
let MEDIA_DEV = false; // tests locaux seulement (variable MEDIA_DEV), jamais en ligne
function mediaUrl(s, base) {
  let u; try { u = new URL(String(s || '').trim(), base); } catch (e) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const h = u.hostname.toLowerCase();
  if (MEDIA_DEV && h === '127.0.0.1') return u;
  if (!MEDIA_HOST.test(h) || /(^|\.)(localhost|local|internal|lan|home|arpa|test|invalid)$/.test(h) || /workers\.dev$/.test(h)) return null;
  if (u.port && u.port !== '80' && u.port !== '443') return null;
  u.username = ''; u.password = ''; u.hash = '';
  return u;
}
async function readCapped(res, max) {
  const r = res.body.getReader(); const parts = []; let n = 0;
  for (;;) { const { done, value } = await r.read(); if (done) break; n += value.length; if (n > max) { try { r.cancel(); } catch (e) {} return null; } parts.push(value); }
  const out = new Uint8Array(n); let o = 0; for (const x of parts) { out.set(x, o); o += x.length; } return out;
}
const MEDIA_UA = 'Mozilla/5.0 (compatible; PulseWork/1.0; fiche contact)';
const attr = (tag, name) => { const m = tag.match(new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i')); return m ? (m[1] ?? m[2] ?? m[3] ?? '').replace(/&amp;/g, '&').trim() : ''; };
const BAD_IMG = /(sprite|pixel|spacer|blank|loader|loading|placeholder|avatar|gravatar|emoji|icon-|\/icons?\/|flag|badge|tripadvisor|facebook|instagram|twitter|linkedin|youtube|pinterest|tiktok|whatsapp|google|paypal|visa|mastercard|cookie|captcha|wp-includes|\.gif(\?|$))/i;
async function mediaSite(req, env, url) {
  MEDIA_DEV = env.MEDIA_DEV === '1';
  const u = mediaUrl(url.searchParams.get('u'));
  if (!u) return err(req, env, 400, 'bad_url', 'Adresse invalide.');
  if (u.protocol === 'http:' && !MEDIA_DEV) u.protocol = 'https:';
  let res, html, base;
  for (const tryU of [u.href, u.href.replace('https:', 'http:')]) {
    try {
      res = await fetch(tryU, { redirect: 'follow', headers: { 'User-Agent': MEDIA_UA, 'Accept': 'text/html,*/*;q=0.5', 'Accept-Language': 'fr,en;q=0.6' }, signal: AbortSignal.timeout(8000) });
      if (!res.ok || !/html/i.test(res.headers.get('content-type') || 'text/html')) { res = null; continue; }
      const b = await readCapped(res, 1500000); if (!b) { res = null; continue; }
      html = new TextDecoder().decode(b); base = mediaUrl(res.url) ? res.url : tryU; break;
    } catch (e) { res = null; }
  }
  if (!html) return json(req, env, 200, { ok: false, logo: '', photos: [] });
  const abs = s => { if (!s || /^data:/i.test(s)) return ''; const x = mediaUrl(s, base); return x ? x.href : ''; };
  const big = set => { if (!set) return ''; let best = '', bw = 0; for (const part of set.split(',')) { const [src, w] = part.trim().split(/\s+/); const n = parseInt(w) || 1; if (n >= bw) { bw = n; best = src; } } return best; };
  let logo = '', touch = '', icon = '', iconSize = 0; const photos = [];
  const add = s => { const a = abs(s); if (a && !BAD_IMG.test(a) && !/logo|\/plugins\/|\.svg(\?|$)/i.test(a) && !photos.includes(a) && a !== logo) photos.push(a); };
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const k = (attr(m[0], 'property') || attr(m[0], 'name')).toLowerCase();
    if (['og:image', 'og:image:secure_url', 'og:image:url', 'twitter:image', 'twitter:image:src'].includes(k)) add(attr(m[0], 'content'));
  }
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = attr(m[0], 'rel').toLowerCase(), href = abs(attr(m[0], 'href')); if (!href) continue;
    if (rel.includes('apple-touch-icon') && !touch) touch = href;
    else if (/(^|\s)icon(\s|$)/.test(rel)) { const n = parseInt((attr(m[0], 'sizes').match(/\d+/) || [0])[0]); if (n >= 96 && n > iconSize) { iconSize = n; icon = href; } }
  }
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const t = m[0], src = attr(t, 'data-src') || attr(t, 'data-lazy-src') || big(attr(t, 'data-srcset')) || big(attr(t, 'srcset')) || attr(t, 'src');
    const meta = (src + ' ' + attr(t, 'alt') + ' ' + attr(t, 'class') + ' ' + attr(t, 'id')).toLowerCase();
    if (/logo/.test(meta)) { if (!logo) { const a = abs(src); if (a && !/\.gif(\?|$)/i.test(a)) logo = a; } continue; }
    const w = parseInt(attr(t, 'width')) || 0, h = parseInt(attr(t, 'height')) || 0;
    if ((w && w < 220) || (h && h < 160)) continue;
    add(src); if (photos.length >= 10) break;
  }
  if (photos.length < 6) for (const m of html.replace(/&quot;|&#0?34;/g, '"').replace(/&#0?39;/g, "'").matchAll(/background(?:-image)?\s*:\s*url\(\s*['"]?([^'")]+)['"]?\s*\)/gi)) { add(m[1]); if (photos.length >= 10) break; }
  return json(req, env, 200, { ok: true, site: base, logo: touch || logo || icon, photos: photos.slice(0, 8) });
}
async function mediaImg(req, env, url) {
  MEDIA_DEV = env.MEDIA_DEV === '1';
  const u = mediaUrl(url.searchParams.get('u'));
  if (!u) return err(req, env, 400, 'bad_url', 'Adresse invalide.');
  const key = new Request('https://media-cache.pulse/' + encodeURIComponent(u.href));
  const cache = caches.default;
  let hit = await cache.match(key);
  if (!hit) {
    let res; try { res = await fetch(u.href, { redirect: 'follow', headers: { 'User-Agent': MEDIA_UA, 'Accept': 'image/avif,image/webp,image/*;q=0.8' }, signal: AbortSignal.timeout(10000) }); } catch (e) { return err(req, env, 502, 'media_fail', 'Image indisponible.'); }
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!res.ok || !/^image\/(jpeg|jpg|png|webp|avif|gif|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(type)) return err(req, env, 502, 'media_fail', 'Image indisponible.');
    const b = await readCapped(res, 6 * 1024 * 1024); if (!b) return err(req, env, 413, 'too_big', 'Image trop lourde.');
    hit = new Response(b, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800' } });
    try { await cache.put(key, hit.clone()); } catch (e) {}
  }
  const h = new Headers({ 'Content-Type': hit.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Content-Disposition': 'inline; filename="image"', ...cors(req, env) });
  return new Response(hit.body, { status: 200, headers: h });
}

async function unlock(req, env, user) {
  const b = await readBody(req), key = 'unlock:' + user.id;
  const att = await env.DB.prepare('SELECT fails, locked_until FROM login_attempts WHERE email = ?').bind(key).first();
  if (att && att.locked_until > Date.now()) return err(req, env, 429, 'locked', "Trop d'essais. Réessaie dans 15 minutes.");
  if (!safeEqual(await pbkdf2(String(b.password || ''), user.salt, user.iterations), user.pass_hash)) {
    const fails = (att ? att.fails : 0) + 1, locked = fails >= 10 ? Date.now() + 15 * 60e3 : 0;
    await env.DB.prepare(`INSERT INTO login_attempts (email, fails, locked_until) VALUES (?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET fails = excluded.fails, locked_until = excluded.locked_until`).bind(key, locked ? 0 : fails, locked).run();
    return err(req, env, 401, 'bad_password', 'Mot de passe incorrect.');
  }
  if (att) await env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(key).run();
  return json(req, env, 200, { ok: true });
}
async function pkDelete(req, env, user) {
  const b = await readBody(req);
  await env.DB.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').bind(String(b.id || ''), user.id).run();
  return json(req, env, 200, { ok: true });
}
/* QR code : le PC demande une ouverture, le téléphone déjà connecté l'approuve, le PC récupère sa session une seule fois. */
const QR_SECONDS = 120;
async function qrStart(req, env) {
  const b = await readBody(req), id = randB64u(12), secret = randB64u(24), now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM qr_logins WHERE expires_at < ?').bind(now),
    env.DB.prepare("INSERT INTO qr_logins (id, secret_hash, status, user_id, device, created_at, expires_at) VALUES (?, ?, 'pending', NULL, ?, ?, ?)")
      .bind(id, await sha256(secret), String(b.device || '').slice(0, 80), now, now + QR_SECONDS * 1e3)]);
  return json(req, env, 200, { id, secret, expiresIn: QR_SECONDS });
}
async function qrPoll(req, env) {
  const b = await readBody(req);
  if (!okB64u(b.id, 40) || !okB64u(b.secret, 60)) return err(req, env, 400, 'qr_expired', ERRMSG.qr_expired);
  const row = await env.DB.prepare('SELECT * FROM qr_logins WHERE id = ?').bind(b.id).first();
  if (!row || row.expires_at < Date.now() || !safeEqual(await sha256(b.secret), row.secret_hash)) return err(req, env, 400, 'qr_expired', ERRMSG.qr_expired);
  if (row.status === 'refused') { await env.DB.prepare('DELETE FROM qr_logins WHERE id = ?').bind(row.id).run(); return err(req, env, 403, 'qr_refused', ERRMSG.qr_refused); }
  if (row.status !== 'approved') return json(req, env, 200, { status: 'pending' });
  const del = await env.DB.prepare("DELETE FROM qr_logins WHERE id = ? AND status = 'approved'").bind(row.id).run();
  if (!del.meta.changes) return err(req, env, 400, 'qr_expired', ERRMSG.qr_expired);
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.user_id).first();
  if (!u || u.disabled) return err(req, env, 403, 'disabled', ERRMSG.disabled);
  const s = await newSession(env, u.id, b.device || row.device, b.devId);
  return json(req, env, 200, { status: 'approved', user: await moi(env, u), ...s });
}
async function qrInfo(req, env, url) {
  const id = url.searchParams.get('id') || '';
  const row = okB64u(id, 40) && await env.DB.prepare('SELECT device, status, expires_at FROM qr_logins WHERE id = ?').bind(id).first();
  if (!row || row.expires_at < Date.now() || row.status !== 'pending') return err(req, env, 400, 'qr_expired', ERRMSG.qr_expired);
  return json(req, env, 200, { device: row.device || '', expiresAt: row.expires_at });
}
async function qrDecide(req, env, user) {
  const b = await readBody(req);
  if (!okB64u(b.id, 40)) return err(req, env, 400, 'qr_expired', ERRMSG.qr_expired);
  const r = await env.DB.prepare("UPDATE qr_logins SET status = ?, user_id = ?, approved_by = ? WHERE id = ? AND status = 'pending' AND expires_at > ?")
    .bind(b.approve ? 'approved' : 'refused', b.approve ? user.id : null, user.tokenHash.slice(0, 16), b.id, Date.now()).run();
  if (!r.meta.changes) return err(req, env, 400, 'qr_expired', ERRMSG.qr_expired);
  return json(req, env, 200, { ok: true });
}

/* ---------- Trafic réel (TomTom) : tuiles servies par le serveur, la clé ne quitte jamais Cloudflare ---------- */
const sessOk = new Map(); // jeton haché → fin de validité en mémoire (évite une lecture de la base par tuile)
// La clé TomTom répond-elle ? Une seule tuile de test (sur le Golfe de Guinée), résultat gardé 30 min ; la clé n'est jamais renvoyée ni écrite.
let tomOk = null, tomAt = 0, tomStatus = 0;
async function trafficReady(env) {
  if (!env.TOMTOM_API_KEY) return false;
  if (tomOk !== null && Date.now() - tomAt < 1800e3) return tomOk;
  try {
    const r = await fetch(`https://api.tomtom.com/traffic/map/4/tile/flow/relative0-dark/6/32/31.png?tileSize=256&key=${encodeURIComponent(env.TOMTOM_API_KEY)}`);
    tomStatus = r.status; tomOk = r.ok && /image/.test(r.headers.get('Content-Type') || '');
    try { await r.arrayBuffer(); } catch (e) {}
  } catch (e) { tomStatus = 0; tomOk = false; }
  tomAt = Date.now(); return tomOk;
}
async function traffic(req, env, ctx, m) {
  if (!env.TOMTOM_API_KEY) return err(req, env, 404, 'traffic_off', 'Trafic non activé.');
  const z = +m[1], x = +m[2], y = +m[3];
  if (!(z >= 6 && z <= 20 && x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z)) return err(req, env, 400, 'tile', 'Tuile invalide.');
  // Réservé aux comptes connectés (la clé gratuite a un quota par jour)
  const tk = /^Bearer\s+([A-Za-z0-9_-]{20,})$/.exec(req.headers.get('Authorization') || '');
  if (!tk) return err(req, env, 401, 'unauthorized', 'Session expirée. Reconnecte-toi.');
  const th = await sha256(tk[1]);
  if (!(sessOk.get(th) > Date.now())) {
    const u = await auth(req, env);
    if (!u) return err(req, env, 401, 'unauthorized', 'Session expirée. Reconnecte-toi.');
    if (await acces(env, u) !== 'ouvert') return err(req, env, 403, 'training', ERRMSG.training);
    if (sessOk.size > 500) sessOk.clear();
    sessOk.set(th, Date.now() + 300e3);
  }
  // Cache Cloudflare 2 min par tuile, commun à tous les appareils
  const cache = caches.default, ck = new Request(`https://traffic.cache/flow/${z}/${x}/${y}.png`);
  let r = await cache.match(ck);
  if (!r) {
    let up = null;
    try { up = await fetch(`https://api.tomtom.com/traffic/map/4/tile/flow/relative0-dark/${z}/${x}/${y}.png?tileSize=256&key=${encodeURIComponent(env.TOMTOM_API_KEY)}`); } catch (e) { console.error('traffic', e.message); }
    if (!up || !up.ok) { if (up) console.error('traffic', up.status); return err(req, env, 502, 'traffic', 'Trafic indisponible.'); }
    r = new Response(up.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=120' } });
    ctx && ctx.waitUntil ? ctx.waitUntil(cache.put(ck, r.clone())) : await cache.put(ck, r.clone());
  }
  const h = new Headers(r.headers); Object.entries(cors(req, env)).forEach(([k, v]) => h.set(k, v)); h.set('Cache-Control', 'private, max-age=120');
  return new Response(r.body, { status: 200, headers: h });
}

async function sessions(req, env, user) {
  const { results } = await env.DB.prepare('SELECT token_hash, device, created_at, last_seen FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen DESC').bind(user.id, Date.now()).all();
  return json(req, env, 200, { sessions: results.map(s => ({ id: s.token_hash.slice(0, 16), device: s.device || '', createdAt: s.created_at, lastSeen: s.last_seen || 0, current: s.token_hash === user.tokenHash })) });
}

/* ---------- Notifications push (Web Push, RFC 8291 + VAPID) ----------
   Les clés VAPID sont créées par le serveur lui-même au premier besoin et restent dans la base : personne ne les manipule. */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com|android\.googleapis\.com)$/;
const NOTIF_KINDS = ['cb', 'rdv', 'tier', 'streak', 'morn', 'team'];
const CLOSED_ST = ['client', 'paye', 'equipe', 'pasinteresse', 'invalide'];
const GOAL_STEPS = [20, 50, 80, 100, 110];
// v34 : ce que l'administrateur apprend de son équipe. Une nouvelle reçue du téléphone attend au plus 24 h (nuit comprise) avant d'être abandonnée.
const TEAM_OUT = { rdv: 'RDV pris', qualifie: 'prospect qualifié', client: 'client signé', paye: 'paiement reçu' };
const TEAM_EV_DAYS = 7, TEAM_WAIT_MS = 24 * 36e5, TEAM_MAX = 4;
const catU8 = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
async function hmac(key, data) { const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return new Uint8Array(await crypto.subtle.sign('HMAC', k, data)); }
let vapidCache = null;
async function vapid(env) {
  if (vapidCache) return vapidCache;
  let row = await env.DB.prepare("SELECT v FROM app_config WHERE k = 'vapid'").first('v');
  if (!row) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const v = JSON.stringify({ priv: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) });
    await env.DB.prepare("INSERT OR IGNORE INTO app_config (k, v) VALUES ('vapid', ?)").bind(v).run();
    row = await env.DB.prepare("SELECT v FROM app_config WHERE k = 'vapid'").first('v');
  }
  const c = JSON.parse(row);
  vapidCache = { pub: c.pub, key: await crypto.subtle.importKey('jwk', c.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
  return vapidCache;
}
async function vapidAuth(env, endpoint) {
  const v = await vapid(env), aud = new URL(endpoint).origin;
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))), p = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://numerika-prospect.onrender.com' })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.key, enc.encode(h + '.' + p));
  return `vapid t=${h}.${p}.${b64u(sig)}, k=${v.pub}`;
}
// Chiffrement aes128gcm du message pour l'appareil (seul lui peut le lire).
async function pushEncrypt(sub, payload) {
  const ua = fromB64u(sub.p256dh), authSecret = fromB64u(sub.auth);
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, kp.privateKey, 256));
  const prkKey = await hmac(authSecret, shared);
  const ikm = await hmac(prkKey, catU8(enc.encode('WebPush: info\0'), ua, asPub, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16)), prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, catU8(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, catU8(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const k = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, catU8(enc.encode(payload), new Uint8Array([2]))));
  const head = new Uint8Array(21); head.set(salt); new DataView(head.buffer).setUint32(16, 4096); head[20] = 65;
  return catU8(head, asPub, ct);
}
let pushSink = null; // tests en local : PUSH_DEV=1 garde les messages au lieu de les envoyer
async function pushTo(env, sub, msg) {
  if (env.PUSH_DEV === '1') { (pushSink = pushSink || []).push({ user: sub.user_id, ...msg }); return true; }
  try {
    const body = await pushEncrypt(sub, JSON.stringify(msg));
    const r = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: await vapidAuth(env, sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(msg.ttl || 14400), Urgency: msg.urgent ? 'high' : 'normal' }, body });
    if (r.status === 404 || r.status === 410) { await env.DB.prepare('DELETE FROM push_subs WHERE id = ?').bind(sub.id).run(); return false; }
    if (!r.ok) { await env.DB.prepare('UPDATE push_subs SET fails = fails + 1 WHERE id = ?').bind(sub.id).run(); console.error('push', r.status); return false; }
    await env.DB.prepare('UPDATE push_subs SET last_ok = ?, fails = 0 WHERE id = ?').bind(Date.now(), sub.id).run();
    return true;
  } catch (e) { console.error('push', e.message); return false; }
}
const notifPrefs = u => { let p = {}; try { p = JSON.parse(u.notif || '{}') || {}; } catch (e) {} return Object.fromEntries(NOTIF_KINDS.map(k => [k, p[k] !== false])); };
async function pushKey(req, env) { return json(req, env, 200, { key: (await vapid(env)).pub }); }
async function pushSub(req, env, user) {
  const b = await readBody(req), s = b.sub || {};
  let u; try { u = new URL(String(s.endpoint || '')); } catch (e) { return err(req, env, 400, 'push_bad', 'Abonnement invalide.'); }
  if (u.protocol !== 'https:' || !PUSH_HOSTS.test(u.hostname) || String(s.endpoint).length > 800 || !okB64u(s.keys && s.keys.p256dh, 120) || !okB64u(s.keys && s.keys.auth, 40)) return err(req, env, 400, 'push_bad', 'Abonnement invalide.');
  const tz = Math.max(-720, Math.min(840, Math.round(+b.tz || 60))), id = await sha256(s.endpoint);
  await env.DB.prepare(`INSERT INTO push_subs (id, user_id, endpoint, p256dh, auth, tz, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, tz = excluded.tz, fails = 0`).bind(id, user.id, s.endpoint, s.keys.p256dh, s.keys.auth, tz, Date.now()).run();
  return json(req, env, 200, { ok: true, prefs: notifPrefs(user) });
}
async function pushUnsub(req, env, user) {
  const b = await readBody(req);
  if (b.endpoint) await env.DB.prepare('DELETE FROM push_subs WHERE id = ? AND user_id = ?').bind(await sha256(String(b.endpoint)), user.id).run();
  return json(req, env, 200, { ok: true });
}
async function pushPrefs(req, env, user) {
  if (req.method === 'GET') { const u = await env.DB.prepare('SELECT notif FROM users WHERE id = ?').bind(user.id).first(); return json(req, env, 200, { prefs: notifPrefs(u || {}) }); }
  const b = await readBody(req), cur = notifPrefs(await env.DB.prepare('SELECT notif FROM users WHERE id = ?').bind(user.id).first() || {});
  for (const k of NOTIF_KINDS) if (typeof (b.prefs || {})[k] === 'boolean') cur[k] = b.prefs[k];
  await env.DB.prepare('UPDATE users SET notif = ? WHERE id = ?').bind(JSON.stringify(cur), user.id).run();
  return json(req, env, 200, { prefs: cur });
}

/* Ce qu'on envoie, et quand. Heure locale de l'appareil ; rien entre 21 h 30 et 7 h. */
const pick = (arr, seed) => arr[Math.abs(seed) % arr.length];
const daySeed = d => Math.floor(Date.parse(d + 'T00:00:00Z') / 864e5);
const hm = s => +s.slice(11, 13) * 60 + +s.slice(14, 16);
const fmtH = s => { const h = +s.slice(11, 13), m = s.slice(14, 16); return m === '00' ? `${h} h` : `${h} h ${m}`; };
const JOURS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'], MOIS = ['janv.', 'févr.', 'mars', 'avril', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const fmtWhen = s => { const d = new Date(String(s).slice(0, 10) + 'T12:00:00Z'); return isNaN(d) ? '' : `${JOURS[d.getUTCDay()]} ${d.getUTCDate() === 1 ? '1er' : d.getUTCDate()} ${MOIS[d.getUTCMonth()]}${s.length > 10 ? ' à ' + fmtH(s) : ''}`; };
const fmtTel = n => { n = String(n || ''); return n.startsWith('+') ? n : n.replace(/(\d{2})(?=\d)/g, '$1 '); }; // comme dans l'app : numéro du Bénin par paires
const prevDay = (d, n = 1) => new Date(Date.parse(d + 'T12:00:00Z') - n * 864e5).toISOString().slice(0, 10);
const minusMin = (iso, min) => new Date(Date.parse(iso + ':00Z') - min * 6e4).toISOString().slice(0, 16);
const MSG = {
  morn: [
    (n, g, s) => [`${n ? n + ', o' : 'O'}n démarre ?`, `Objectif du jour : ${g} appels. Le premier est le plus dur.`],
    (n, g, s) => [s > 1 ? `Série de ${s} jours en jeu` : 'Les appels du jour t\'attendent', `${g} appels aujourd'hui${s > 1 ? ' pour passer à ' + (s + 1) + ' jours' : ''}.`],
    (n, g) => ['Ton prochain client est dans la liste', `On vise ${g} appels. Premier appel maintenant ?`],
    (n, g) => [`Bonjour${n ? ' ' + n : ''}`, `${g} appels, et la journée est gagnée.`],
    (n, g, s) => ['Le téléphone chauffe déjà ?', s ? `Ta flamme est à ${s} jour${s > 1 ? 's' : ''}. On l'entretient.` : `Objectif ${g}. Allume la flamme.`]
  ],
  streak: [
    (left, s) => [`Ta série de ${s} jours est en danger`, `Plus que ${left} appel${left > 1 ? 's' : ''} pour la garder.`],
    (left, s) => [`${left} appel${left > 1 ? 's' : ''} pour sauver ta flamme`, `${s} jour${s > 1 ? 's' : ''} d'affilée. Ce serait dommage de s'arrêter là.`],
    (left, s) => ['La flamme faiblit', `Encore ${left} appel${left > 1 ? 's' : ''} et la série passe à ${s + 1} jours.`],
    (left, s) => [`Série de ${s} jours : dernier appel ?`, `Il en manque ${left} avant ce soir.`]
  ],
  tier: [
    g => [`Palier ${g} franchi`, 'La barre de feu monte. Continue sur ta lancée.'],
    g => [`${g} appels aujourd'hui`, 'Peu de gens tiennent ce rythme. Bravo.'],
    g => [`Palier ${g} atteint`, g >= 100 ? 'Journée hors norme.' : 'Prochain palier en vue.']
  ]
};
/* v34 : chaque passage (toutes les 5 min) ne lit que ce qui le concerne, grâce aux index de migrations-007.sql.
   Avant, il relisait tout l'historique de chaque abonné et celui de toute l'équipe. */
const IS_CALL = "COALESCE(json_extract(data, '$.outcome'), '') NOT IN ('note', 'statut')";
const AT = "json_extract(data, '$.at')";
// Jours d'affilée où l'objectif est atteint, avant aujourd'hui (60 au plus). S'arrête dès que la réponse est connue.
async function streakOf(env, uid, day, goalFor) {
  let s = 0;
  for (const [a, b] of [[1, 1], [2, 8], [9, 60]]) {
    const { results } = await env.DB.prepare(`SELECT substr(${AT}, 1, 10) AS d, COUNT(*) AS n FROM records WHERE user_id = ?1 AND kind = 'c' AND deleted = 0 AND ${AT} >= ?2 AND ${AT} < ?3 AND ${IS_CALL} GROUP BY 1`)
      .bind(uid, prevDay(day, b), prevDay(day, a - 1)).all();
    const per = Object.fromEntries(results.map(r => [r.d, r.n]));
    for (let i = a; i <= b; i++) { const d = prevDay(day, i); if ((per[d] || 0) < goalFor(d)) return s; s++; }
  }
  return s;
}
// Heure du premier appel de chaque jour, sur les 28 derniers jours : { jour: minutes }.
async function firstCalls(env, uid, day) {
  const days = Array.from({ length: 28 }, (_, i) => prevDay(day, i + 1));
  const { results } = await env.DB.prepare(`SELECT j.value AS d, (SELECT ${AT} FROM records WHERE user_id = ?1 AND kind = 'c' AND deleted = 0 AND ${AT} >= j.value AND ${AT} < j.value || 'Z' AND ${IS_CALL} ORDER BY ${AT} LIMIT 1) AS at FROM json_each(?2) j`)
    .bind(uid, JSON.stringify(days)).all();
  return Object.fromEntries(results.filter(r => r.at).map(r => [r.d, hm(r.at)]));
}
// Une fois par jour (2 h UTC) : ménage des journaux.
async function pushClean(env, nowMs) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM notif_log WHERE at < ?').bind(nowMs - 21 * 864e5),
    env.DB.prepare('DELETE FROM team_events WHERE recv < ?').bind(nowMs - 30 * 864e5)]);
}
async function pushTick(env, nowMs = Date.now()) {
  const d0 = new Date(nowMs); if (d0.getUTCHours() === 2 && d0.getUTCMinutes() < 5) await pushClean(env, nowMs);
  const { results: subs } = await env.DB.prepare('SELECT * FROM push_subs WHERE fails < 20').all();
  if (!subs.length) return { users: 0, sent: 0 };
  const byUser = new Map(); for (const s of subs) { if (!byUser.has(s.user_id)) byUser.set(s.user_id, []); byUser.get(s.user_id).push(s); }
  const { results: users } = await env.DB.prepare(`SELECT u.id, u.role, u.notif, u.disabled, (SELECT MAX(last_seen) FROM sessions s WHERE s.user_id = u.id) AS seen FROM users u`).all();
  const uById = new Map(users.map(u => [u.id, u]));
  const awake = [];
  for (const [uid, list] of byUser) {
    const u = uById.get(uid); if (!u || u.disabled) continue;
    const now = new Date(nowMs + list[0].tz * 6e4).toISOString().slice(0, 16), min = hm(now);
    if (min < 7 * 60 || min >= 21 * 60 + 30) continue; // la nuit : rien
    awake.push({ uid, u, list, now, day: now.slice(0, 10), min });
  }
  if (!awake.length) return { users: byUser.size, sent: 0 };
  // Tout ce que la plupart des passages demandent, en un seul lot : réglages, fiches à échéance, appels du jour, notifications déjà traitées.
  const qMeta = env.DB.prepare("SELECT id, data FROM records WHERE user_id = ? AND kind = 'm' AND id IN ('userName', 'dailyGoal', 'goalHist') AND deleted = 0");
  const qDue = env.DB.prepare("SELECT data FROM records WHERE user_id = ?1 AND kind = 'p' AND deleted = 0 AND json_extract(data, '$.nextAt') >= ?2 AND json_extract(data, '$.nextAt') < ?3");
  const qToday = env.DB.prepare(`SELECT COUNT(*) AS n FROM records WHERE user_id = ?1 AND kind = 'c' AND deleted = 0 AND ${AT} >= ?2 AND ${AT} < ?3 AND ${IS_CALL}`);
  const qLog = env.DB.prepare('SELECT k, day, capped FROM notif_log WHERE user_id = ?1 AND day IN (?2, ?3)');
  const got = await env.DB.batch(awake.flatMap(a => [qMeta.bind(a.uid), qDue.bind(a.uid, minusMin(a.now, 24 * 60), a.day + 'Z'), qToday.bind(a.uid, a.day, a.day + 'Z'), qLog.bind(a.uid, a.day, prevDay(a.day))]));
  let sent = 0;
  for (const [i, { uid, u, list, now, day, min }] of awake.entries()) {
    const [rMeta, rDue, rToday, rLog] = got.slice(i * 4, i * 4 + 4).map(r => r.results);
    const prefs = notifPrefs(u), P = [], M = {};
    for (const r of rMeta) { try { const d = JSON.parse(r.data); if (d) M[r.id] = d.value; } catch (e) {} }
    for (const r of rDue) { try { const d = JSON.parse(r.data); if (d) P.push(d); } catch (e) {} }
    const name = typeof M.userName === 'string' ? M.userName.split(' ')[0] : '';
    const snap = n => GOAL_STEPS.reduce((b, g) => Math.abs(g - n) < Math.abs(b - n) ? g : b, 20);
    const goalFor = d => snap(+((M.goalHist || {})[d] || M.dailyGoal || 20));
    const today = rToday[0].n, goal = goalFor(day);
    const done = new Set(rLog.map(r => r.k)); let capUsed = rLog.filter(r => r.capped && r.day === day).length;
    const log = (k, capped) => { done.add(k); return env.DB.prepare('INSERT OR IGNORE INTO notif_log (user_id, k, day, capped, at) VALUES (?, ?, ?, ?, ?)').bind(uid, k, day, capped ? 1 : 0, nowMs); };
    const send = async msg => { let okAny = false; for (const s of list) if (await pushTo(env, s, msg)) okAny = true; if (okAny) sent++; return okAny; };
    const inApp = u.seen && nowMs - u.seen < 3 * 6e4;
    const writes = [];
    // 1. Rappels de fiches arrivés à l'heure (regroupés s'il y en a plusieurs)
    if (prefs.cb) {
      const due = [];
      for (const p of P) if (p.nextType !== 'rdv' && !CLOSED_ST.includes(p.status) && p.nextAt <= now) { const k = `cb:${p.id}:${p.nextAt}`; if (!done.has(k)) due.push([p, k]); }
      if (due.length) {
        const nm = p => p.name || 'une fiche';
        await send(due.length === 1 ? { title: `Rappel : ${nm(due[0][0])}`, body: pick(['C\'est l\'heure de rappeler.', 'Le moment prévu est arrivé.', 'À rappeler maintenant.'], daySeed(day) + hm(now)), tag: 'cb', url: '#today', kind: 'cb' }
          : { title: `${due.length} rappels à faire`, body: due.slice(0, 3).map(x => nm(x[0])).join(', ') + (due.length > 3 ? '…' : ''), tag: 'cb', url: '#today', kind: 'cb' });
        due.forEach(x => writes.push(log(x[1], 0)));
      }
    }
    // 2. RDV : le matin du jour (à partir de 7 h 30) et 1 h avant
    if (prefs.rdv) {
      const later = P.filter(p => p.nextType === 'rdv' && !CLOSED_ST.includes(p.status) && p.nextAt.slice(0, 10) === day && p.nextAt > now).sort((a, b) => a.nextAt.localeCompare(b.nextAt));
      if (later.length && min >= 7 * 60 + 30 && min < 12 * 60 && !done.has('rdvm:' + day)) {
        await send({ title: later.length > 1 ? `${later.length} RDV aujourd'hui` : 'RDV aujourd\'hui', body: later.slice(0, 3).map(p => `${p.name || 'RDV'} à ${fmtH(p.nextAt)}`).join(' · '), tag: 'rdvm', url: '#today', kind: 'rdv' });
        writes.push(log('rdvm:' + day, 0));
      }
      for (const p of later) {
        const diff = hm(p.nextAt) - min, k = `rdvh:${p.id}:${p.nextAt}`;
        if (diff > 0 && diff <= 65 && !done.has(k)) {
          const l2 = [p.rdvPlace, fmtTel((p.phones || [])[0])].filter(Boolean).join(' · ');
          await send({ title: 'RDV dans 1 h', body: `${p.name || 'Rendez-vous'} à ${fmtH(p.nextAt)}${l2 ? '\n' + l2 : ''}`, tag: 'rdvh-' + p.id, url: '#today', kind: 'rdv', urgent: true }); writes.push(log(k, 0));
        }
      }
    }
    // 3. Palier franchi (si l'app n'est pas ouverte : sinon la barre de feu le montre déjà)
    if (prefs.tier) {
      const g = [...GOAL_STEPS].reverse().find(x => today >= x);
      if (g && !done.has(`tier:${day}:${g}`)) {
        if (!inApp && capUsed < 3) { await send({ title: pick(MSG.tier, daySeed(day))(g)[0], body: pick(MSG.tier, daySeed(day))(g)[1], tag: 'tier', url: '#home', kind: 'tier' }); capUsed++; writes.push(log(`tier:${day}:${g}`, 1)); }
        else writes.push(log(`tier:${day}:${g}`, 0));
      }
    }
    // 4. Rappel du matin, à l'heure où les appels commencent d'habitude
    if (prefs.morn && today === 0 && capUsed < 3 && !done.has('morn:' + day)) {
      const firsts = await firstCalls(env, uid, day);
      const fm = Object.values(firsts).sort((a, b) => a - b), start = fm.length >= 3 ? fm[Math.floor(fm.length / 2)] : 9 * 60;
      // Jour habituel : avec au moins 2 semaines d'historique, seulement les jours de la semaine où il y a eu des appels ; sinon tous sauf le dimanche.
      const wd = new Date(day + 'T12:00:00Z').getUTCDay(), keys = Object.keys(firsts).sort(), long = keys.length && keys[0] <= prevDay(day, 14);
      const usual = long ? keys.some(k => new Date(k + 'T12:00:00Z').getUTCDay() === wd) : wd !== 0;
      if (usual && min >= Math.max(7 * 60, start - 10) && min < start + 90) {
        const m = pick(MSG.morn, daySeed(day))(name, goal, await streakOf(env, uid, day, goalFor));
        await send({ title: m[0], body: m[1], tag: 'morn', url: '#today', kind: 'morn' }); capUsed++; writes.push(log('morn:' + day, 1));
      }
    }
    // 5. Série en danger, le soir
    if (prefs.streak && today < goal && min >= 18 * 60 + 30 && capUsed < 3 && !done.has('streak:' + day)) {
      const streak = await streakOf(env, uid, day, goalFor);
      if (streak >= 1) {
        const m = pick(MSG.streak, daySeed(day))(goal - today, streak);
        await send({ title: m[0], body: m[1], tag: 'streak', url: '#today', kind: 'streak' }); capUsed++; writes.push(log('streak:' + day, 1));
      }
    }
    // 6. Équipe (administrateur) : RDV, qualifiés et clients des commerciaux, dans l'ordre où le serveur les a reçus
    if (u.role === 'admin' && prefs.team) {
      const { results: ev } = await env.DB.prepare(`SELECT e.user_id, e.call_id, r.data, r.deleted, (SELECT data FROM records m WHERE m.user_id = e.user_id AND m.kind = 'm' AND m.id = 'userName') AS nm, x.email AS em,
          (SELECT data FROM records p WHERE p.user_id = e.user_id AND p.kind = 'p' AND p.id = json_extract(r.data, '$.prospectId')) AS pr
        FROM team_events e LEFT JOIN records r ON r.user_id = e.user_id AND r.kind = 'c' AND r.id = e.call_id LEFT JOIN users x ON x.id = e.user_id
        WHERE e.done = 0 AND e.recv > ? ORDER BY e.recv LIMIT ${TEAM_MAX}`).bind(nowMs - TEAM_WAIT_MS).all();
      for (const r of ev) {
        const val = t => { try { return JSON.parse(t || 'null') || {}; } catch (e) { return {}; } };
        const c = val(r.data), pr = val(r.pr), end = () => writes.push(env.DB.prepare('UPDATE team_events SET done = 1 WHERE user_id = ? AND call_id = ?').bind(r.user_id, r.call_id));
        if (r.deleted || !TEAM_OUT[c.outcome]) { end(); continue; } // appel effacé ou corrigé entre-temps
        const who = val(r.nm).value || (r.em || '').split('@')[0];
        // RDV : la date, le lieu et le numéro du client, comme demandé par Kevin.
        const rdv = ['rdv', 'qualifie'].includes(c.outcome) && c.nextAt;
        const l1 = [pr.name || 'Voir dans Scoring', rdv ? fmtWhen(c.nextAt) : ''].filter(Boolean).join(' · ');
        const l2 = rdv ? [c.place || 'Lieu non indiqué', fmtTel(c.phone || (pr.phones || [])[0])].filter(Boolean).join(' · ') : '';
        // Envoi raté : la nouvelle reste en attente et repart au passage suivant.
        if (!await send({ title: `${who} : ${TEAM_OUT[c.outcome]}`, body: l1 + (l2 ? '\n' + l2 : ''), tag: 'team-' + r.call_id, url: '#stats', kind: 'team', ttl: 86400, urgent: c.outcome === 'rdv' })) break;
        end();
      }
    }
    if (writes.length) await env.DB.batch(writes);
  }
  return { users: byUser.size, sent };
}

// Ce que la formation et l'envoi de fiches empruntent au serveur (rien n'est refait à côté).
const AIDE = { json, err, cors, readBody, nameOf, memberOf, mailOn, sendMail, appUrl, notifPrefs, pushTo, plusTard: (ctx, x) => { const y = Promise.resolve(x).catch(e => console.error('formation', e.message)); if (ctx && ctx.waitUntil) ctx.waitUntil(y); } };

export default {
  async scheduled(ev, env, ctx) { ctx.waitUntil(pushTick(env).catch(e => console.error('tick', e.message))); },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req, env) });
    try {
      const p = url.pathname, post = req.method === 'POST';
      if (p === '/api/health') return json(req, env, 200, { ok: true });
      if (p === '/api/open' && req.method === 'GET') {
        const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first('n');
        const tr = await trafficReady(env);
        return json(req, env, 200, { signupOpen: n === 0, mail: mailOn(env), mailReady: await mailReady(env), traffic: !!env.TOMTOM_API_KEY, trafficReady: tr, ...(env.TOMTOM_API_KEY && !tr ? { trafficStatus: tomStatus } : {}) });
      }
      if (p === '/api/dev/mail' && env.MAIL_DEV === '1') return json(req, env, 200, devMail || {});
      if (p === '/api/dev/push' && env.PUSH_DEV === '1') { const s = pushSink || []; pushSink = null; return json(req, env, 200, { sink: s }); }
      if (p === '/api/dev/tick' && env.PUSH_DEV === '1') return json(req, env, 200, await pushTick(env, +url.searchParams.get('now') || Date.now()));
      const tm = req.method === 'GET' && /^\/api\/traffic\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.png$/.exec(p);
      if (tm) return await traffic(req, env, ctx, tm);
      if (post && p === '/api/signup') return await signup(req, env);
      if (post && p === '/api/login') return await login(req, env);
      if (post && p === '/api/login/code') return await loginCode(req, env);
      if (post && p === '/api/password/forgot') return await forgot(req, env);
      if (post && p === '/api/password/reset') return await resetPassword(req, env);
      if (post && p === '/api/passkey/login/start') return await pkLoginStart(req, env);
      if (post && p === '/api/passkey/login/finish') return await pkLoginFinish(req, env);
      if (post && p === '/api/qr/start') return await qrStart(req, env);
      if (post && p === '/api/qr/poll') return await qrPoll(req, env);
      const user = await auth(req, env);
      if (!user) return err(req, env, 401, 'unauthorized', 'Session expirée. Reconnecte-toi.');
      if (p === '/api/me' && req.method === 'GET') return await status(req, env, user);
      if (post && p === '/api/passkey/register/start') return await pkRegStart(req, env, user);
      if (post && p === '/api/passkey/register/finish') return await pkRegFinish(req, env, user);
      if (p === '/api/passkeys' && req.method === 'GET') return await pkList(req, env, user);
      if (post && p === '/api/passkeys/delete') return await pkDelete(req, env, user);
      if (post && p === '/api/unlock') return await unlock(req, env, user);
      if (p === '/api/push/key' && req.method === 'GET') return await pushKey(req, env);
      if (post && p === '/api/push/sub') return await pushSub(req, env, user);
      if (post && p === '/api/push/unsub') return await pushUnsub(req, env, user);
      if (p === '/api/push/prefs') return await pushPrefs(req, env, user);
      if (p === '/api/qr/info' && req.method === 'GET') return await qrInfo(req, env, url);
      if (p === '/api/training' || p.startsWith('/api/training/')) return await formation(req, env, ctx, url, user, AIDE);
      // v35 : le verrou. Sans accès ouvert, aucune fiche ne part ni n'arrive, même en contournant l'écran. Un appel noté reste sur le téléphone et part à l'ouverture.
      if ((p === '/api/sync' || p.startsWith('/api/media/')) && await acces(env, user) !== 'ouvert') return err(req, env, 403, 'training', ERRMSG.training);
      if (p === '/api/media/site' && req.method === 'GET') return await mediaSite(req, env, url);
      if (p === '/api/media/img' && req.method === 'GET') return await mediaImg(req, env, url);
      if (post && p === '/api/qr/decide') return await qrDecide(req, env, user);
      if (p.startsWith('/api/admin/')) {
        if (user.role !== 'admin') return err(req, env, 403, 'forbidden', "Réservé à l'administrateur.");
        if (p === '/api/admin/users' && req.method === 'GET') return await adminUsers(req, env);
        if (post && p === '/api/admin/users') return await adminCreate(req, env);
        if (post && p === '/api/admin/users/password') return await adminReset(req, env, user);
        if (post && p === '/api/admin/users/invite') return await adminInvite(req, env);
        if (post && p === '/api/admin/users/state') return await adminState(req, env);
        if (post && p === '/api/admin/users/logout') return await adminLogout(req, env);
        if (post && p === '/api/admin/users/name') return await adminName(req, env);
        if (post && p === '/api/admin/users/delete') return await adminRemove(req, env, user);
        if (p === '/api/admin/users/data' && req.method === 'GET') return await adminData(req, env, url);
        if (p === '/api/admin/scoring' && req.method === 'GET') return await adminScoring(req, env, url);
        if (p === '/api/admin/training') return await adminFormation(req, env, url, user, AIDE);
        if (post && p === '/api/admin/prospects/send') return await envoyer(req, env, user, AIDE);
        if (post && p === '/api/admin/prospects/undo') return await retirer(req, env, user, AIDE);
        return err(req, env, 404, 'not_found', 'Introuvable.');
      }
      if (post && p === '/api/sync') return await sync(req, env, user);
      if (post && p === '/api/password/change') return await changePassword(req, env, user);
      if (post && p === '/api/verify/send') {
        if (user.email_verified) return json(req, env, 200, { ok: true, already: true });
        if (!mailOn(env)) return err(req, env, 503, 'mail_off', "L'envoi d'e-mails n'est pas encore activé.");
        const b = await readBody(req);
        return json(req, env, 200, { ok: true, ticket: await newCode(env, user, 'verify', b.device), sentTo: maskEmail(user.email) });
      }
      if (post && p === '/api/verify') {
        const b = await readBody(req);
        const row = await useCode(env, b.ticket, b.code, 'verify');
        if (row.user_id !== user.id) return err(req, env, 400, 'code_expired', 'Code expiré.');
        await env.DB.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').bind(user.id).run();
        return json(req, env, 200, { ok: true });
      }
      if (post && p === '/api/settings') {
        const b = await readBody(req);
        if (typeof b.twoStep === 'boolean') await env.DB.prepare('UPDATE users SET two_step = ? WHERE id = ?').bind(b.twoStep ? 1 : 0, user.id).run();
        return json(req, env, 200, { ok: true });
      }
      if (p === '/api/sessions' && req.method === 'GET') return await sessions(req, env, user);
      if (post && p === '/api/sessions/revoke') {
        const b = await readBody(req);
        if (b.others) await env.DB.batch([
          env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').bind(user.id, user.tokenHash),
          env.DB.prepare('DELETE FROM devices WHERE user_id = ? AND dev_hash IS NOT ?').bind(user.id, user.dev_hash || null)]);
        else if (typeof b.id === 'string' && /^[A-Za-z0-9_-]{16}$/.test(b.id)) await env.DB.batch([
          env.DB.prepare('DELETE FROM devices WHERE user_id = ? AND dev_hash IN (SELECT dev_hash FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 16) = ? AND token_hash <> ?) AND dev_hash IS NOT ?').bind(user.id, user.id, b.id, user.tokenHash, user.dev_hash || null),
          env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 16) = ? AND token_hash <> ?').bind(user.id, b.id, user.tokenHash)]);
        seenDev.clear();
        return json(req, env, 200, { ok: true });
      }
      if (post && p === '/api/account/delete') {
        // v34 : un commercial ne supprime plus son compte (ses appels, RDV et ventes disparaissaient chez l'administrateur, qui garde ce droit dans Équipe).
        if (user.role !== 'admin') return err(req, env, 403, 'forbidden', "Seul l'administrateur peut supprimer un compte.");
        const b = await readBody(req);
        if (!safeEqual(await pbkdf2(String(b.password || ''), user.salt, user.iterations), user.pass_hash)) return err(req, env, 401, 'bad_current', 'Mot de passe incorrect.');
        await env.DB.batch([
          env.DB.prepare('DELETE FROM records WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM codes WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM devices WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM passkeys WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM push_subs WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM notif_log WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM team_events WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM training_progress WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM training_attempts WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM admin_log WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(user.email),
          env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id)
        ]);
        return json(req, env, 200, { ok: true });
      }
      if (post && p === '/api/logout') {
        await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.tokenHash).run();
        return json(req, env, 200, { ok: true });
      }
      return err(req, env, 404, 'not_found', 'Introuvable.');
    } catch (e) {
      if (e.status) return json(req, env, e.status, { error: e.message, message: ERRMSG[e.message] || 'Requête refusée.', ...(e.left != null ? { left: e.left } : {}) });
      console.error(e);
      return err(req, env, 500, 'server', 'Erreur du serveur.');
    }
  }
};

const ERRMSG = {
  pk_expired: 'La demande a expiré. Réessaie.',
  pk_bad: 'Empreinte non reconnue. Réessaie ou utilise ton mot de passe.',
  pk_unknown: 'Cette clé n\u2019est liée à aucun compte. Connecte-toi avec ton mot de passe puis ajoute ton empreinte.',
  pk_unsupported: 'Cet appareil ne permet pas encore la connexion par empreinte.',
  pk_last: 'L\u2019empreinte est obligatoire sur ton compte : garde au moins un appareil.',
  passkey_required: 'Ton compte se connecte avec ton empreinte, ou par QR code depuis ton téléphone.',
  qr_expired: 'Ce QR code a expiré. Affiche-en un nouveau.',
  qr_refused: 'Connexion refusée sur le téléphone.',
  disabled: 'Ce compte est désactivé. Contacte ton administrateur.',
  training: 'Termine ta formation pour ouvrir Pulse Work.',
  wait: 'Un code vient d\u2019être envoyé. Attends une minute avant d\u2019en redemander un.',
  too_many_codes: 'Trop de codes demandés. Réessaie dans une heure.',
  code_expired: 'Ce code a expiré. Demande un nouveau code.',
  code_locked: 'Trop d\u2019essais avec ce code. Demande un nouveau code.',
  bad_code: 'Code incorrect.',
  mail_failed: 'L\u2019e-mail n\u2019a pas pu partir. Réessaie dans un instant.',
  too_big: 'Requête trop grosse.', bad_json: 'Requête illisible.'
};
