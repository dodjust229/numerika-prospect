/* Pulse Work · l'administrateur envoie des fiches dans le compte d'un commercial, et peut retirer un envoi.
 * - Jamais de fiche écrasée : même numéro dans le même domaine = déjà connue, on n'y touche pas (même règle que l'import de l'app).
 * - Chaque fiche porte le numéro de son envoi (lot) ; retirer un envoi laisse les fiches déjà appelées ou modifiées. */

const LOT_MAX = 300, FICHES_MAX = 5000;
const TXT = { name: 160, category: 120, city: 160, country: 80, website: 300, problem: 600, service: 300, intro: 2000, goal: 600, notes: 4000, email: 200, maps: 600 };
const tel = n => typeof n === 'string' && /^\+?\d{8,16}$/.test(n);
const net = n => (typeof n === 'string' && n.startsWith('+229') ? n.slice(4) : n); // numéro du Bénin : sans indicatif, comme dans l'app
const cle = n => n[0] === '+' ? n.slice(-9) : n.slice(-8); // comme phoneKey dans l'app
const bas = s => String(s).replace(/[A-Z]/g, c => c.toLowerCase()); // comme lower() dans la base
const CLE_SQL = "CASE WHEN substr(ph.value, 1, 1) = '+' THEN substr(ph.value, -9) ELSE substr(ph.value, -8) END";

// Parmi ces repères (« domaine|clé » ou « domaine|n:nom »), lesquels existent déjà chez ce commercial ?
async function deja(env, uid, toks) {
  const { results } = await env.DB.prepare(`SELECT DISTINCT tok FROM (
      SELECT json_extract(r.data, '$.domain') || '|' || ${CLE_SQL} AS tok FROM records r, json_each(r.data, '$.phones') ph WHERE r.user_id = ?1 AND r.kind = 'p' AND r.deleted = 0
      UNION ALL SELECT json_extract(data, '$.domain') || '|n:' || lower(json_extract(data, '$.name')) FROM records WHERE user_id = ?1 AND kind = 'p' AND deleted = 0)
    WHERE tok IN (SELECT value FROM json_each(?2))`).bind(uid, JSON.stringify(toks)).all();
  return new Set(results.map(r => r.tok));
}
// Ces numéros sont-ils déjà chez un autre commercial ? (deux personnes appelleraient la même entreprise)
async function ailleurs(env, uid, cles) {
  const { results } = await env.DB.prepare(`SELECT ${CLE_SQL} AS k, MIN(r.user_id) AS uid FROM users u JOIN records r ON r.user_id = u.id AND r.kind = 'p' AND r.deleted = 0, json_each(r.data, '$.phones') ph
    WHERE u.role <> 'admin' AND u.id <> ?1 AND ${CLE_SQL} IN (SELECT value FROM json_each(?2)) GROUP BY 1`).bind(uid, JSON.stringify(cles)).all();
  return Object.fromEntries(results.map(r => [r.k, r.uid]));
}
const textes = (l, max, n) => (Array.isArray(l) ? l : []).slice(0, n).filter(x => typeof x === 'string' && x && x.length <= max);

export async function envoyer(req, env, me, h) {
  const { json, err, readBody, memberOf } = h, b = await readBody(req), u = await memberOf(env, b.id);
  if (!u) return err(req, env, 404, 'not_found', 'Compte introuvable.');
  if (b.verifier) { // avant l'envoi : rien n'est écrit
    const v = b.verifier;
    return json(req, env, 200, { deja: [...await deja(env, u.id, textes(v.reperes, 240, FICHES_MAX * 3))], ailleurs: await ailleurs(env, u.id, textes(v.cles, 12, FICHES_MAX * 3)) });
  }
  const rows = Array.isArray(b.fiches) ? b.fiches : [], lot = String(b.lot || '');
  if (!/^[A-Za-z0-9-]{8,40}$/.test(lot)) return err(req, env, 400, 'bad_row', 'Envoi invalide.');
  if (!rows.length || rows.length > LOT_MAX) return err(req, env, 413, 'too_many', 'Trop de fiches en une fois.');
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.at || '') ? b.at : new Date(Date.now() + 36e5).toISOString().slice(0, 16);
  const fiches = [];
  for (const r of rows) {
    if (!r || !/^[A-Za-z0-9_-]{6,60}$/.test(r.id || '')) return err(req, env, 400, 'bad_row', 'Fiche invalide.');
    const s = k => (typeof r[k] === 'string' ? r[k].trim().slice(0, TXT[k]) : ''), n = v => (Number.isFinite(v) ? v : undefined), domain = String(r.domain || '').trim().slice(0, 80);
    const phones = [...new Set((Array.isArray(r.phones) ? r.phones : []).map(net).filter(tel))].slice(0, 6);
    if (!domain || (!s('name') && !phones.length)) return err(req, env, 400, 'bad_row', 'Une fiche n\'a ni nom ni numéro, ou pas de domaine.');
    fiches.push({ id: r.id, num: 0, name: s('name') || 'Sans nom', domain, category: s('category'), whatsapp: tel(r.whatsapp) ? r.whatsapp : '', phones, city: s('city'), country: s('country'), website: s('website'),
      priority: String(r.priority || '').toUpperCase().slice(0, 1), problem: s('problem'), service: s('service'), intro: s('intro'), goal: s('goal'), notes: s('notes'), email: s('email'), maps: s('maps'), lat: n(r.lat), lon: n(r.lon),
      status: 'nouveau', createdAt: at, updatedAt: at, lot, lotAt: at });
  }
  // Le contrôle des doublons est refait ici, au moment d'écrire : le même fichier envoyé deux fois n'ajoute rien.
  const reperes = f => (f.phones.length ? f.phones.map(p => `${f.domain}|${cle(p)}`) : [`${f.domain}|n:${bas(f.name)}`]);
  const connus = await deja(env, u.id, [...new Set(fiches.flatMap(reperes))]), neuves = [];
  for (const f of fiches) { const t = reperes(f); if (t.some(x => connus.has(x))) continue; t.forEach(x => connus.add(x)); neuves.push(f); }
  if (neuves.length) {
    const max = (await env.DB.prepare("SELECT MAX(json_extract(data, '$.num')) AS n FROM records WHERE user_id = ? AND kind = 'p' AND deleted = 0").bind(u.id).first('n')) || 0;
    neuves.forEach((f, i) => { f.num = max + i + 1; });
    // Chaque ligne reçoit son propre numéro de version : le téléphone du commercial les recevra toutes, page après page.
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET seq = seq + ? WHERE id = ?').bind(neuves.length, u.id),
      env.DB.prepare(`INSERT INTO records (user_id, kind, id, data, u, deleted, seq)
        SELECT ?1, 'p', json_extract(j.value, '$.id'), j.value, ?3, 0, (SELECT seq FROM users WHERE id = ?1) - ?4 + j.key + 1 FROM json_each(?2) j WHERE true
        ON CONFLICT(user_id, kind, id) DO NOTHING`).bind(u.id, JSON.stringify(neuves), Date.now(), neuves.length),
      env.DB.prepare("INSERT INTO admin_log (at, by_id, user_id, action, detail) VALUES (?, ?, ?, 'fiches', ?)").bind(Date.now(), me.id, u.id, `${neuves.length} · ${lot}`)]);
  }
  return json(req, env, 200, { ajoutees: neuves.length, deja: fiches.length - neuves.length });
}

export async function retirer(req, env, me, h) {
  const { json, err, readBody, memberOf } = h, b = await readBody(req), u = await memberOf(env, b.id), lot = String(b.lot || '');
  if (!u || !/^[A-Za-z0-9-]{8,40}$/.test(lot)) return err(req, env, 404, 'not_found', 'Envoi introuvable.');
  const DU_LOT = "r.user_id = ?1 AND r.kind = 'p' AND r.deleted = 0 AND json_extract(r.data, '$.lot') = ?2";
  const INTACTE = "json_extract(r.data, '$.status') = 'nouveau' AND COALESCE(json_extract(r.data, '$.lastCallAt'), '') = '' AND json_extract(r.data, '$.updatedAt') = json_extract(r.data, '$.lotAt') AND r.id NOT IN (SELECT COALESCE(json_extract(data, '$.prospectId'), '') FROM records WHERE user_id = ?1 AND kind = 'c' AND deleted = 0)";
  const { n, ok } = await env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(${INTACTE}), 0) AS ok FROM records r WHERE ${DU_LOT}`).bind(u.id, lot).first();
  if (ok) await env.DB.batch([
    env.DB.prepare('UPDATE users SET seq = seq + ? WHERE id = ?').bind(ok, u.id),
    env.DB.prepare(`UPDATE records SET deleted = 1, u = ?3, seq = x.s FROM (SELECT r.id AS id, (SELECT seq FROM users WHERE id = ?1) - ?4 + ROW_NUMBER() OVER (ORDER BY r.id) AS s FROM records r WHERE ${DU_LOT} AND ${INTACTE}) x
      WHERE records.user_id = ?1 AND records.kind = 'p' AND records.id = x.id`).bind(u.id, lot, Date.now(), ok),
    env.DB.prepare("INSERT INTO admin_log (at, by_id, user_id, action, detail) VALUES (?, ?, ?, 'fiches retirées', ?)").bind(Date.now(), me.id, u.id, `${ok} · ${lot}`)]);
  return json(req, env, 200, { retirees: ok || 0, gardees: (n || 0) - (ok || 0) });
}
