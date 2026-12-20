/* Numérika Prospect · API de synchronisation (Cloudflare Worker + D1).
 * - Comptes : e-mail + mot de passe (PBKDF2-SHA256), jetons de session aléatoires stockés hachés.
 * - Le premier compte créé est l'admin ; ensuite les inscriptions sont fermées (comptes commerciaux : lot 3).
 * - Synchro : chaque fiche / appel / réglage est une ligne ; la plus récente gagne (u = heure du changement),
 *   les suppressions sont douces (la donnée reste en base), un compteur par utilisateur sert de curseur.
 * - Isolation : chaque requête ne lit et n'écrit que les lignes de l'utilisateur du jeton. */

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
const json = (req, env, status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(req, env) }
});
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

async function auth(req, env) {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,})$/.exec(req.headers.get('Authorization') || '');
  if (!m) return null;
  const th = await sha256(m[1]);
  const row = await env.DB.prepare(`SELECT s.user_id, s.expires_at, s.last_seen, s.dev_hash, u.id, u.email, u.role, u.email_verified, u.two_step, u.disabled, u.pk_required, u.pass_hash, u.salt, u.iterations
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
  return json(req, env, 200, { user: pub(u), ...s });
}

async function loginCode(req, env) {
  const b = await readBody(req);
  const row = await useCode(env, b.ticket, b.code, 'login');
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.user_id).first();
  if (!u) return err(req, env, 400, 'code_expired', 'Code expiré.');
  const s = await newSession(env, u.id, b.device || row.device, b.devId);
  return json(req, env, 200, { user: pub(u), ...s });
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
  return json(req, env, 200, { user: pub({ ...u, email_verified: 1 }), ...s });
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
    const stmts = [];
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
    }
    // Un lot D1 est une transaction : chaque ligne reçoit un numéro de version unique et croissant.
    const res = await env.DB.batch(stmts);
    for (let i = 1; i < res.length; i += 2) applied += res[i].meta.changes || 0;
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
      (SELECT MAX(last_seen) FROM sessions s WHERE s.user_id = u.id) AS seen
    FROM users u ORDER BY u.created_at`).all();
  return json(req, env, 200, { mail: mailOn(env), users: results.map(r => ({ id: r.id, email: r.email, role: r.role, createdAt: r.created_at, name: nameOf(r.nm), lastSeen: r.seen || null, disabled: !!r.disabled, passkeys: r.pkn || 0 })) });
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
  const stmts = [env.DB.prepare(`INSERT INTO users (id, email, pass_hash, salt, iterations, role, seq, created_at) VALUES (?, ?, ?, ?, ?, 'member', ?, ?)`)
    .bind(id, email, hash, salt, PBKDF2_ITER, name ? 1 : 0, new Date().toISOString())];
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
  const prospects = [], calls = [];
  for (const r of results) { let d; try { d = JSON.parse(r.data); } catch (e) { continue; } if (d) (r.kind === 'p' ? prospects : calls).push(d); }
  return json(req, env, 200, { prospects, calls });
}
async function adminScoring(req, env, url) {
  const from = url.searchParams.get('from') || '', to = url.searchParams.get('to') || '';
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to) return err(req, env, 400, 'range', 'Période invalide.');
  const { results: users } = await env.DB.prepare(`SELECT u.id, u.email, u.role, (SELECT data FROM records r WHERE r.user_id = u.id AND r.kind = 'm' AND r.id = 'userName' AND r.deleted = 0) AS nm FROM users u ORDER BY u.created_at`).all();
  const rows = [];
  for (const u of users) {
    const { results: recs } = await env.DB.prepare("SELECT kind, data FROM records WHERE user_id = ? AND deleted = 0 AND kind IN ('c', 'p')").bind(u.id).all();
    const r = { id: u.id, email: u.email, role: u.role, name: nameOf(u.nm), calls: 0, treated: 0, reached: 0, qual: 0, rdvev: 0, rdv: 0, clients: 0, noanswer: 0, ca: 0, paid: 0 };
    const sets = { treated: new Set(), reached: new Set(), qual: new Set(), rdvev: new Set(), rdv: new Set(), clients: new Set(), noanswer: new Set() };
    for (const x of recs) {
      let d; try { d = JSON.parse(x.data); } catch (e) { continue; } if (!d) continue;
      if (x.kind === 'c') {
        const day = String(d.at || '').slice(0, 10); if (day < from || day > to) continue;
        const o = d.outcome === 'statut' ? ({ pasjoint: 'pasrepondu' }[d.status] || d.status) : d.outcome, pid = d.prospectId;
        if (d.outcome !== 'note' && d.outcome !== 'statut') { r.calls++; sets.treated.add(pid); if (o !== 'pasrepondu' && o !== 'invalide') sets.reached.add(pid); }
        if (o === 'qualifie') sets.qual.add(pid); if (o === 'rdvev') sets.rdvev.add(pid); if (o === 'rdv') sets.rdv.add(pid);
        if (o === 'client' || o === 'paye') sets.clients.add(pid); if (o === 'pasrepondu') sets.noanswer.add(pid);
      } else for (const sl of (Array.isArray(d.sales) ? d.sales : [])) {
        const day = String(sl.at || '').slice(0, 10); if (day < from || day > to) continue;
        r.ca += Math.max(0, Number(sl.amount) || 0); r.paid += Math.max(0, Math.min(Number(sl.paid) || 0, Number(sl.amount) || 0));
      }
    }
    for (const k in sets) r[k] = sets[k].size;
    rows.push(r);
  }
  return json(req, env, 200, { from, to, rows });
}

async function status(req, env, user) {
  const r = await env.DB.prepare("SELECT SUM(kind = 'p' AND deleted = 0) AS prospects, SUM(kind = 'c' AND deleted = 0) AS calls FROM records WHERE user_id = ?").bind(user.id).first();
  const pk = await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').bind(user.id).first('n');
  return json(req, env, 200, { user: pub(user), prospects: r.prospects || 0, calls: r.calls || 0, mail: mailOn(env), traffic: !!env.TOMTOM_API_KEY, passkeys: pk || 0 });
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
  return json(req, env, 200, { user: pub(u), ...s });
}
async function pkList(req, env, user) {
  // La clé publique n'est pas un secret : l'appareil s'en sert pour vérifier son déverrouillage par empreinte, même hors ligne.
  const { results } = await env.DB.prepare('SELECT id, name, pubkey, alg, created_at, last_used FROM passkeys WHERE user_id = ? ORDER BY created_at').bind(user.id).all();
  return json(req, env, 200, { passkeys: results.map(r => ({ id: r.id, name: r.name, publicKey: r.pubkey, alg: r.alg, createdAt: r.created_at, lastUsed: r.last_used || 0 })) });
}
// Déverrouillage de l'app par mot de passe (secours de l'empreinte) : vérifie sans créer de session ; 10 erreurs = 15 min d'attente.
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
  return json(req, env, 200, { status: 'approved', user: pub(u), ...s });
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
    if (!(await auth(req, env))) return err(req, env, 401, 'unauthorized', 'Session expirée. Reconnecte-toi.');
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

export default {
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
      if (p === '/api/qr/info' && req.method === 'GET') return await qrInfo(req, env, url);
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
        if (p === '/api/admin/users/data' && req.method === 'GET') return await adminData(req, env, url);
        if (p === '/api/admin/scoring' && req.method === 'GET') return await adminScoring(req, env, url);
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
        const b = await readBody(req);
        if (!safeEqual(await pbkdf2(String(b.password || ''), user.salt, user.iterations), user.pass_hash)) return err(req, env, 401, 'bad_current', 'Mot de passe incorrect.');
        await env.DB.batch([
          env.DB.prepare('DELETE FROM records WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM codes WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM devices WHERE user_id = ?').bind(user.id),
          env.DB.prepare('DELETE FROM passkeys WHERE user_id = ?').bind(user.id),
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
  wait: 'Un code vient d\u2019être envoyé. Attends une minute avant d\u2019en redemander un.',
  too_many_codes: 'Trop de codes demandés. Réessaie dans une heure.',
  code_expired: 'Ce code a expiré. Demande un nouveau code.',
  code_locked: 'Trop d\u2019essais avec ce code. Demande un nouveau code.',
  bad_code: 'Code incorrect.',
  mail_failed: 'L\u2019e-mail n\u2019a pas pu partir. Réessaie dans un instant.',
  too_big: 'Requête trop grosse.', bad_json: 'Requête illisible.'
};
