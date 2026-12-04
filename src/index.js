// natsel Control Plane (POC): gene pool, species and populations in D1; traffic distributions
// are published to KV, where the Breeder reads them. The API needs a panel session, a bearer token or Cloudflare Access;
// the panel itself is static assets in public/.

import { authenticate } from './auth.js';
import { login, logout } from './session.js';
import {
  ALL,
  HttpError,
  SLUG,
  completeGenotype,
  orphanAlleles,
  parseDistribution,
  parseGene,
  parseRule,
  planSync,
  populationIndex,
  snapshot,
} from './rules.js';

const ok = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 2), { status, headers: { 'content-type': 'application/json' } });

async function body(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'body must be JSON');
  }
}

// ---------- reads ----------

async function liveGenes(db) {
  const { results } = await db
    .prepare(
      `SELECT g.name, g.description, COUNT(a.idx) AS alleles, json_group_array(a.label) AS labels
       FROM genes g JOIN alleles a ON a.gene = g.name
       WHERE g.removed_at IS NULL GROUP BY g.name ORDER BY g.name`,
    )
    .all();
  return results.map((g) => ({ ...g, labels: JSON.parse(g.labels) }));
}

/** Genotypes of species over live genes: `{ species_id: { gene: allele } }`. */
async function genotypes(db, { liveOnly = true } = {}) {
  const { results } = await db
    .prepare(
      `SELECT sa.species_id, sa.gene, sa.allele FROM species_alleles sa
       JOIN genes g ON g.name = sa.gene AND g.removed_at IS NULL
       JOIN species s ON s.id = sa.species_id ${liveOnly ? 'WHERE s.extinct_at IS NULL' : ''}`,
    )
    .all();
  const out = {};
  for (const r of results) (out[r.species_id] ??= {})[r.gene] = r.allele;
  return out;
}

async function getPopulation(db, id) {
  const p = await db.prepare('SELECT * FROM populations WHERE id = ?').bind(id).first();
  if (!p) throw new HttpError(404, `no population ${id}`);
  const { results } = await db
    .prepare('SELECT species_id, share_bp FROM distributions WHERE population_id = ? ORDER BY species_id')
    .bind(id)
    .all();
  return { ...p, rule: JSON.parse(p.rule || '{}'), distribution: results };
}

const baseSpecies = (db) => db.prepare('SELECT id, name FROM species WHERE base = 1').first();

// ---------- KV publishing ----------

async function publish(env, populationId) {
  const p = await getPopulation(env.DB, populationId);
  const [gt, genes, { results: named }, base] = await Promise.all([
    genotypes(env.DB, { liveOnly: false }),
    liveGenes(env.DB),
    env.DB.prepare("SELECT id, name FROM species WHERE name IS NOT NULL AND name != ''").all(),
    baseSpecies(env.DB),
  ]);
  const snap = snapshot(p, p.distribution, gt, {
    names: Object.fromEntries(named.map((s) => [s.id, s.name])),
    genes: Object.fromEntries(genes.map((g) => [g.name, g.labels])),
    base,
  });
  await env.DISTRIBUTIONS.put(`population:${p.id}`, JSON.stringify(snap));
  return snap;
}

/** KV `populations`: which population a visitor belongs to, in the order the Breeder tries them (TASK-70.20). */
async function publishIndex(env) {
  const { results } = await env.DB.prepare('SELECT id, rule, priority FROM populations').all();
  const index = populationIndex(results);
  await env.DISTRIBUTIONS.put('populations', JSON.stringify(index));
  return index;
}

async function publishAll(env) {
  const { results } = await env.DB.prepare('SELECT id FROM populations').all();
  for (const { id } of results) await publish(env, id);
  await publishIndex(env);
}

const history = (db, actor, event, { species_id = null, population_id = null, detail = {} } = {}) =>
  db
    .prepare('INSERT INTO history (actor, event, species_id, population_id, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(actor, event, species_id, population_id, JSON.stringify(detail));

// ---------- handlers ----------

async function pool(env) {
  const genes = await liveGenes(env.DB);
  const gt = await genotypes(env.DB);
  return ok({ genes, species: Object.keys(gt).length, orphans: orphanAlleles(genes, Object.values(gt)) });
}

async function createGene(env, request, actor) {
  const gene = parseGene(await body(request));
  const db = env.DB;
  if (await db.prepare('SELECT 1 FROM genes WHERE name = ?').bind(gene.name).first()) {
    throw new HttpError(409, `gene ${gene.name} exists (gene names are never reused)`);
  }
  // A deployed gene already branches the code, so every live species gets it with the default allele 0.
  await db.batch([
    db.prepare('INSERT INTO genes (name, description) VALUES (?, ?)').bind(gene.name, gene.description),
    ...gene.alleles.map((label, idx) =>
      db.prepare('INSERT INTO alleles (gene, idx, label) VALUES (?, ?, ?)').bind(gene.name, idx, label),
    ),
    db
      .prepare(
        `INSERT INTO species_alleles (species_id, gene, allele) SELECT id, ?, 0 FROM species WHERE extinct_at IS NULL`,
      )
      .bind(gene.name),
    history(db, actor, 'gene.created', { detail: gene }),
  ]);
  await publishAll(env);
  return pool(env).then(async (r) => ok({ gene: gene.name, ...(await r.json()) }, 201));
}

async function removeGene(env, name, actor) {
  const res = await env.DB.prepare(`UPDATE genes SET removed_at = datetime('now') WHERE name = ? AND removed_at IS NULL`)
    .bind(name)
    .run();
  if (!res.meta.changes) throw new HttpError(404, `no live gene ${name}`);
  await history(env.DB, actor, 'gene.removed', { detail: { name } }).run();
  await publishAll(env);
  return ok({ removed: name });
}

// Sync with the genes found in the deployed code (called by the site's deploy pipeline, TASK-70.16).
// Body: { genes: [{ name, alleles: [label] }], dry_run? }. Conflicts are reported, never applied.
async function syncGenes(env, request, actor) {
  const { genes, dry_run = false } = (await body(request)) ?? {};
  const db = env.DB;
  const { results } = await db
    .prepare(
      `SELECT g.name, COUNT(a.idx) AS alleles, g.removed_at IS NOT NULL AS removed
       FROM genes g JOIN alleles a ON a.gene = g.name GROUP BY g.name`,
    )
    .all();
  const plan = planSync(genes, results.map((r) => ({ ...r, removed: Boolean(r.removed) })));
  const changed = plan.create.length + plan.add_alleles.length + plan.remove.length > 0;
  if (dry_run || !changed) return ok({ dry_run, changed: false, ...plan });

  const stmts = [];
  for (const g of plan.create) {
    stmts.push(
      db.prepare('INSERT INTO genes (name, description) VALUES (?, ?)').bind(g.name, g.description),
      ...g.alleles.map((label, idx) =>
        db.prepare('INSERT INTO alleles (gene, idx, label) VALUES (?, ?, ?)').bind(g.name, idx, label),
      ),
      // A deployed gene already branches the code, so every live species gets it with the default allele 0.
      db
        .prepare(`INSERT INTO species_alleles (species_id, gene, allele) SELECT id, ?, 0 FROM species WHERE extinct_at IS NULL`)
        .bind(g.name),
      history(db, actor, 'gene.created', { detail: { ...g, via: 'sync' } }),
    );
  }
  for (const a of plan.add_alleles) {
    stmts.push(
      ...a.labels.map((label, i) =>
        db.prepare('INSERT INTO alleles (gene, idx, label) VALUES (?, ?, ?)').bind(a.gene, a.from + i, label),
      ),
      history(db, actor, 'gene.alleles_added', { detail: { ...a, via: 'sync' } }),
    );
  }
  for (const name of plan.remove) {
    stmts.push(
      db.prepare(`UPDATE genes SET removed_at = datetime('now') WHERE name = ? AND removed_at IS NULL`).bind(name),
      history(db, actor, 'gene.removed', { detail: { name, via: 'sync' } }),
    );
  }
  await db.batch(stmts);
  await publishAll(env);
  const p = await (await pool(env)).json();
  return ok({ dry_run, changed: true, ...plan, orphans: p.orphans });
}

async function listSpecies(env, url) {
  const all = url.searchParams.get('all') === '1';
  const { results } = await env.DB.prepare(
    `SELECT * FROM species ${all ? '' : 'WHERE extinct_at IS NULL'} ORDER BY created_at, id`,
  ).all();
  const gt = await genotypes(env.DB, { liveOnly: false });
  return ok(results.map((s) => ({ ...s, genotype: gt[s.id] ?? {} })));
}

async function createSpecies(env, request, actor) {
  const { name = '', parent_id = null, alleles = {} } = await body(request);
  const db = env.DB;
  const genes = await liveGenes(db);
  const genotype = completeGenotype(genes, alleles);
  const key = JSON.stringify(genotype);
  for (const [id, g] of Object.entries(await genotypes(db))) {
    if (JSON.stringify(completeGenotype(genes, g)) === key) {
      throw new HttpError(409, `species ${id} already has this genotype`);
    }
  }
  if (parent_id && !(await db.prepare('SELECT 1 FROM species WHERE id = ?').bind(parent_id).first())) {
    throw new HttpError(400, `no parent species ${parent_id}`);
  }
  const id = `sp-${crypto.randomUUID().slice(0, 8)}`;
  await db.batch([
    db.prepare('INSERT INTO species (id, name, parent_id) VALUES (?, ?, ?)').bind(id, String(name), parent_id),
    ...Object.entries(genotype).map(([gene, allele]) =>
      db.prepare('INSERT INTO species_alleles (species_id, gene, allele) VALUES (?, ?, ?)').bind(id, gene, allele),
    ),
    history(db, actor, 'species.created', { species_id: id, detail: { parent_id, genotype } }),
  ]);
  return ok({ id, name, parent_id, genotype, status: 'draft' }, 201);
}

async function approveSpecies(env, id, actor) {
  const db = env.DB;
  const res = await db
    .prepare(`UPDATE species SET approved_at = datetime('now'), approved_by = ? WHERE id = ? AND extinct_at IS NULL AND approved_at IS NULL`)
    .bind(actor, id)
    .run();
  if (!res.meta.changes) throw new HttpError(409, `species ${id} is not a live draft`);
  await history(db, actor, 'species.approved', { species_id: id }).run();
  return ok({ approved: id });
}

async function extinctSpecies(env, id, actor) {
  const db = env.DB;
  const s = await db.prepare('SELECT * FROM species WHERE id = ? AND extinct_at IS NULL').bind(id).first();
  if (!s) throw new HttpError(404, `no live species ${id}`);
  if (s.base) throw new HttpError(409, 'the base species (Wildtype) cannot go extinct');
  const { results: used } = await db
    .prepare('SELECT population_id FROM distributions WHERE species_id = ? AND share_bp > 0')
    .bind(id)
    .all();
  if (used.length) {
    throw new HttpError(409, 'species still has traffic; set its share to 0 first', used.map((u) => u.population_id));
  }
  const gt = await genotypes(db);
  const genes = await liveGenes(db);
  const before = new Set(orphanAlleles(genes, Object.values(gt)).map((o) => `${o.gene}=${o.allele}`));
  delete gt[id];
  const lost = orphanAlleles(genes, Object.values(gt)).filter((o) => !before.has(`${o.gene}=${o.allele}`));
  if (lost.length) throw new HttpError(409, 'species is the last carrier of these alleles', lost);
  await db.batch([
    db.prepare(`UPDATE species SET extinct_at = datetime('now') WHERE id = ?`).bind(id),
    db.prepare('DELETE FROM distributions WHERE species_id = ?').bind(id),
    history(db, actor, 'species.extinct', { species_id: id }),
  ]);
  return ok({ extinct: id });
}

async function speciesHistory(env, id) {
  const { results } = await env.DB.prepare('SELECT * FROM history WHERE species_id = ? ORDER BY id').bind(id).all();
  return ok(results.map((h) => ({ ...h, detail: JSON.parse(h.detail) })));
}

function parsePriority(priority) {
  if (!Number.isInteger(priority) || priority < 0 || priority > 999999) {
    throw new HttpError(400, 'priority must be an integer 0…999999 (lower is tried first)');
  }
  return priority;
}

async function createPopulation(env, request, actor) {
  const { id, name = '', rule, priority = 100 } = (await body(request)) ?? {};
  if (typeof id !== 'string' || !SLUG.test(id)) throw new HttpError(400, 'id must be a lowercase slug');
  if (await env.DB.prepare('SELECT 1 FROM populations WHERE id = ?').bind(id).first()) {
    throw new HttpError(409, `population ${id} exists`);
  }
  const parsed = parseRule(rule);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO populations (id, name, rule, priority) VALUES (?, ?, ?, ?)').bind(
      id,
      String(name),
      JSON.stringify(parsed),
      parsePriority(priority),
    ),
    history(env.DB, actor, 'population.created', { population_id: id, detail: { rule: parsed, priority } }),
  ]);
  await publish(env, id);
  await publishIndex(env);
  return ok(await getPopulation(env.DB, id), 201);
}

/** PATCH /api/populations/:id `{ name?, rule?, priority? }`; `all` takes only a name. */
async function updatePopulation(env, id, request, actor) {
  const p = await getPopulation(env.DB, id);
  const b = (await body(request)) ?? {};
  if (id === ALL && (b.rule !== undefined || b.priority !== undefined)) {
    throw new HttpError(400, '`all` matches everybody and always comes last; only its name can change');
  }
  const next = {
    name: b.name === undefined ? p.name : String(b.name),
    rule: b.rule === undefined ? p.rule : parseRule(b.rule),
    priority: b.priority === undefined ? p.priority : parsePriority(b.priority),
  };
  await env.DB.batch([
    env.DB.prepare('UPDATE populations SET name = ?, rule = ?, priority = ? WHERE id = ?').bind(
      next.name,
      JSON.stringify(next.rule),
      next.priority,
      id,
    ),
    history(env.DB, actor, 'population.updated', { population_id: id, detail: next }),
  ]);
  await publishIndex(env);
  return ok(await getPopulation(env.DB, id));
}

async function deletePopulation(env, id, actor) {
  if (id === ALL) throw new HttpError(409, '`all` is built in and cannot be deleted');
  await getPopulation(env.DB, id);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM distributions WHERE population_id = ?').bind(id),
    env.DB.prepare('DELETE FROM populations WHERE id = ?').bind(id),
    history(env.DB, actor, 'population.deleted', { population_id: id }),
  ]);
  await env.DISTRIBUTIONS.delete(`population:${id}`);
  await publishIndex(env);
  return ok({ deleted: id });
}

async function setDistribution(env, id, request, actor) {
  const db = env.DB;
  await getPopulation(db, id);
  const rows = parseDistribution(await body(request));
  if (id === ALL) {
    const base = await baseSpecies(db);
    if (base && !rows.some((r) => r.species_id === base.id)) {
      throw new HttpError(409, 'the base species (Wildtype) always stays in `all`; give it a share of 0 instead');
    }
  }
  const live = await genotypes(db);
  const dead = rows.filter((r) => !live[r.species_id]).map((r) => r.species_id);
  if (dead.length) throw new HttpError(400, 'unknown or extinct species', dead);
  const { results: drafts } = await db
    .prepare(`SELECT id FROM species WHERE approved_at IS NULL AND id IN (${rows.map(() => '?').join(',')})`)
    .bind(...rows.map((r) => r.species_id))
    .all();
  const blocked = drafts.map((d) => d.id).filter((sid) => rows.find((r) => r.species_id === sid).share_bp > 0);
  if (blocked.length) throw new HttpError(409, 'draft species cannot get traffic; approve them first', blocked);
  await db.batch([
    db.prepare('DELETE FROM distributions WHERE population_id = ?').bind(id),
    ...rows.map((r) =>
      db
        .prepare('INSERT INTO distributions (population_id, species_id, share_bp) VALUES (?, ?, ?)')
        .bind(id, r.species_id, r.share_bp),
    ),
    db.prepare('UPDATE populations SET version = version + 1 WHERE id = ?').bind(id),
    history(db, actor, 'distribution.set', { population_id: id, detail: rows }),
  ]);
  return ok(await publish(env, id));
}

// ---------- statistics (TASK-70.11) ----------

const STATS_PARAMS = ['population', 'from', 'to', 'dim', 'group', 'goal'];

/**
 * GET /api/stats: the site Worker's /natsel/stats (hourly aggregates in its D1), fetched over the service binding
 * SITE, or STATS_URL when there is no binding (local dev). The STATS_TOKEN secret never reaches the browser.
 */
async function stats(env, url) {
  if (!env.STATS_TOKEN || (!env.SITE && !env.STATS_URL)) throw new HttpError(503, 'statistics are not configured');
  const target = new URL(env.STATS_URL || 'https://natsel.vapnik.de/natsel/stats');
  for (const k of STATS_PARAMS) {
    const v = url.searchParams.get(k);
    if (v) target.searchParams.set(k, v);
  }
  const request = new Request(target, { headers: { Authorization: `Bearer ${env.STATS_TOKEN}` } });
  const res = await (env.SITE && !env.STATS_URL ? env.SITE.fetch(request) : fetch(request));
  const data = await res.json().catch(() => ({ error: `site answered ${res.status}` }));
  if (!res.ok) throw new HttpError(res.status === 400 ? 400 : 502, data.error ?? 'statistics unavailable');
  return ok(data);
}

/** GET /api/history?limit=200: newest first, for the panel's timeline of births, extinctions and distributions. */
async function allHistory(env, url) {
  const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 200));
  const { results } = await env.DB.prepare('SELECT * FROM history ORDER BY id DESC LIMIT ?').bind(limit).all();
  return ok(results.map((r) => ({ ...r, detail: JSON.parse(r.detail || '{}') })));
}

// ---------- router ----------

async function route(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/api/login' && request.method === 'POST') return login(request, env);
  if (url.pathname === '/api/logout' && request.method === 'POST') return logout();
  const actor = await authenticate(request, env);
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const m = request.method;
  const [res, id, sub] = parts;

  if (res === 'me' && !id && m === 'GET') return ok({ login: actor });
  if (res === 'pool' && !id && m === 'GET') return pool(env);
  // Republish every snapshot and the populations index, e.g. after a migration (TASK-70.20).
  if (res === 'publish' && !id && m === 'POST') {
    await publishAll(env);
    await history(env.DB, actor, 'publish.all', {}).run();
    return ok({ published: true });
  }
  if (res === 'stats' && !id && m === 'GET') return stats(env, url);
  if (res === 'history' && !id && m === 'GET') return allHistory(env, url);
  if (res === 'genes') {
    if (!id && m === 'GET') return ok(await liveGenes(env.DB));
    if (!id && m === 'POST') return createGene(env, request, actor);
    if (id === 'sync' && !sub && m === 'POST') return syncGenes(env, request, actor);
    if (id && !sub && m === 'DELETE') return removeGene(env, id, actor);
  }
  if (res === 'species') {
    if (!id && m === 'GET') return listSpecies(env, url);
    if (!id && m === 'POST') return createSpecies(env, request, actor);
    if (id && sub === 'extinct' && m === 'POST') return extinctSpecies(env, id, actor);
    if (id && sub === 'approve' && m === 'POST') return approveSpecies(env, id, actor);
    if (id && sub === 'history' && m === 'GET') return speciesHistory(env, id);
  }
  if (res === 'populations') {
    if (!id && m === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM populations').all();
      const order = new Map(populationIndex(results).map((p, i) => [p.id, i]));
      return ok(results.map((p) => ({ ...p, rule: JSON.parse(p.rule || '{}') })).sort((a, b) => order.get(a.id) - order.get(b.id)));
    }
    if (!id && m === 'POST') return createPopulation(env, request, actor);
    if (id && !sub && m === 'GET') return ok(await getPopulation(env.DB, id));
    if (id && !sub && m === 'DELETE') return deletePopulation(env, id, actor);
    if (id && !sub && m === 'PATCH') return updatePopulation(env, id, request, actor);
    if (id && sub === 'distribution' && m === 'PUT') return setDistribution(env, id, request, actor);
    if (id && sub === 'snapshot' && m === 'GET') {
      return ok(JSON.parse((await env.DISTRIBUTIONS.get(`population:${id}`)) ?? 'null'));
    }
  }
  throw new HttpError(404, 'not found');
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (e) {
      if (e instanceof HttpError) return ok({ error: e.message, detail: e.detail }, e.status);
      console.error(e);
      return ok({ error: 'internal error' }, 500);
    }
  },
};
