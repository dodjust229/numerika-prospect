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

async function newSession(env, userId, device) {
  const token = randB64u(32);
  const exp = Date.now() + SESSION_DAYS * 864e5;
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, device, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256(token), userId, String(device || '').slice(0, 80), new Date().toISOString(), exp).run();
  return { token, expiresAt: exp };
}
async function auth(req, env) {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,})$/.exec(req.headers.get('Authorization') || '');
  if (!m) return null;
  const th = await sha256(m[1]);
  const row = await env.DB.prepare('SELECT s.user_id, s.expires_at, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').bind(th).first();
  if (!row) return null;
  if (row.expires_at < Date.now()) { await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(th).run(); return null; }
  // Session glissante : prolongée si elle a plus d'un jour.
  const exp = Date.now() + SESSION_DAYS * 864e5;
  if (exp - row.expires_at > 864e5) await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(exp, th).run();
  return { id: row.user_id, email: row.email, role: row.role, tokenHash: th };
}

async function signup(req, env) {
  const b = await readBody(req);
  const email = normEmail(b.email), password = String(b.password || '');
  if (!validEmail(email)) return err(req, env, 400, 'email', 'Adresse e-mail invalide.');
  if (password.length < 8 || password.length > 200) return err(req, env, 400, 'password', 'Le mot de passe doit faire au moins 8 caractères.');
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first('n');
  if (count > 0) return err(req, env, 403, 'closed', "Les inscriptions sont fermées. Seul l'administrateur peut créer des comptes.");
  const id = crypto.randomUUID(), salt = randB64u(16);
  const hash = await pbkdf2(password, salt, PBKDF2_ITER);
  try {
    // INSERT conditionnel : si deux inscriptions arrivent en même temps, une seule passe.
    const r = await env.DB.prepare(`INSERT INTO users (id, email, pass_hash, salt, iterations, role, seq, created_at)
      SELECT ?, ?, ?, ?, ?, 'admin', 0, ? WHERE NOT EXISTS (SELECT 1 FROM users)`)
      .bind(id, email, hash, salt, PBKDF2_ITER, new Date().toISOString()).run();
    if (!r.meta.changes) return err(req, env, 403, 'closed', "Les inscriptions sont fermées. Seul l'administrateur peut créer des comptes.");
  } catch (e) { return err(req, env, 409, 'exists', 'Ce compte existe déjà.'); }
  const s = await newSession(env, id, b.device);
  return json(req, env, 200, { user: { id, email, role: 'admin' }, ...s });
}

async function login(req, env) {
  const b = await readBody(req);
  const email = normEmail(b.email), password = String(b.password || '');
  const att = await env.DB.prepare('SELECT fails, locked_until FROM login_attempts WHERE email = ?').bind(email).first();
  if (att && att.locked_until > Date.now()) return err(req, env, 429, 'locked', 'Trop d\'essais. Réessaie dans 15 minutes.');
  const u = await env.DB.prepare('SELECT id, email, pass_hash, salt, iterations, role FROM users WHERE email = ?').bind(email).first();
  const hash = await pbkdf2(password, u ? u.salt : 'x-no-user', u ? u.iterations : PBKDF2_ITER);
  if (!u || !safeEqual(hash, u.pass_hash)) {
    const fails = (att ? att.fails : 0) + 1;
    const locked = fails >= 10 ? Date.now() + 15 * 60e3 : 0;
    await env.DB.prepare(`INSERT INTO login_attempts (email, fails, locked_until) VALUES (?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET fails = excluded.fails, locked_until = excluded.locked_until`).bind(email, locked ? 0 : fails, locked).run();
    return err(req, env, 401, 'bad_credentials', 'E-mail ou mot de passe incorrect.');
  }
  if (att) await env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(email).run();
  const s = await newSession(env, u.id, b.device);
  return json(req, env, 200, { user: { id: u.id, email: u.email, role: u.role }, ...s });
}

async function sync(req, env, user) {
  const b = await readBody(req);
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

async function status(req, env, user) {
  const r = await env.DB.prepare("SELECT SUM(kind = 'p' AND deleted = 0) AS prospects, SUM(kind = 'c' AND deleted = 0) AS calls FROM records WHERE user_id = ?").bind(user.id).first();
  return json(req, env, 200, { user: { id: user.id, email: user.email, role: user.role }, prospects: r.prospects || 0, calls: r.calls || 0 });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req, env) });
    try {
      const p = url.pathname;
      if (p === '/api/health') return json(req, env, 200, { ok: true });
      if (p === '/api/signup' && req.method === 'POST') return await signup(req, env);
      if (p === '/api/login' && req.method === 'POST') return await login(req, env);
      if (p === '/api/open' && req.method === 'GET') {
        const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first('n');
        return json(req, env, 200, { signupOpen: n === 0 });
      }
      const user = await auth(req, env);
      if (!user) return err(req, env, 401, 'unauthorized', 'Session expirée. Reconnecte-toi.');
      if (p === '/api/me' && req.method === 'GET') return await status(req, env, user);
      if (p === '/api/sync' && req.method === 'POST') return await sync(req, env, user);
      if (p === '/api/logout' && req.method === 'POST') {
        await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.tokenHash).run();
        return json(req, env, 200, { ok: true });
      }
      return err(req, env, 404, 'not_found', 'Introuvable.');
    } catch (e) {
      if (e.status) return err(req, env, e.status, e.message, 'Requête refusée.');
      console.error(e);
      return err(req, env, 500, 'server', 'Erreur du serveur.');
    }
  }
};
