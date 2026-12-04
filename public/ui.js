// Shared UI of the demo panel (TASK-70.21): DOM builder, API, toast, modal, chips and the data context
// every screen reads (genes with their P(best) and status, species, populations, statistics).

import { colorSlots, dayList, hourOf } from './charts.js';
import { alleleStates, geneArms, geneStatus, letter, pBest } from './model.js';

export const $ = (id) => document.getElementById(id);

/** Tiny DOM builder: h('div', { class: 'x', onclick }, child, 'text', [more]). Text is never parsed as HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list' && k !== 'style') el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

let onUnauthorized = () => {};
export const setUnauthorized = (fn) => (onUnauthorized = fn);

export async function api(path, options = {}) {
  const res = await fetch(`/api/${path}`, { headers: { 'content-type': 'application/json' }, ...options });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== 'login') onUnauthorized();
  if (!res.ok) throw Object.assign(new Error(data.error ?? res.statusText), { status: res.status, detail: data.detail });
  return data;
}
export const send = (path, method, body) => api(path, { method, body: JSON.stringify(body) });

let toastTimer;
export function toast(msg, kind = 'ok') {
  const t = $('toast');
  t.textContent = msg;
  t.className = `show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 4000);
}
export const fail = (err) => toast(err.detail ? `${err.message}: ${JSON.stringify(err.detail)}` : err.message, 'err');

// ---------- modal ----------

/** Opens the modal with a title and content (nodes or a promise of nodes). Esc and the backdrop close it. */
export function modal(title, content, { wide = true } = {}) {
  const dlg = $('modal');
  const body = h('div', { class: 'modal-body' }, h('p', { class: 'muted' }, 'Loading…'));
  dlg.className = wide ? 'wide' : '';
  dlg.replaceChildren(
    h('header', {}, h('h2', {}, title), h('button', { class: 'ghost icon', 'aria-label': 'Close', onclick: () => dlg.close() }, '✕')),
    body,
  );
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = 0;
  Promise.resolve(content).then(
    (nodes) => body.replaceChildren(...[nodes].flat(Infinity).filter(Boolean)),
    (err) => body.replaceChildren(h('p', { class: 'error' }, err.message)),
  );
  return dlg;
}
export const closeModal = () => $('modal').open && $('modal').close();

// ---------- chips ----------

export const speciesLabel = (s) => s?.name || s?.id || '?';
export const isDraft = (s) => s && !s.extinct_at && !s.approved_at;

/** Allele chip: a letter A/C/G/T; colour slot = allele index (A is the neutral grey of Wildtype). */
export const alleleChip = (idx, title) => h('span', { class: `allele a${idx % 4}`, title }, letter(idx));

export const STATUS = {
  active: ['Active', 'The alleles compete for traffic.'],
  pending: ['Pending', 'No views yet: waiting for traffic.'],
  suspended: ['Suspended', 'Only one allele has traffic now. The others are preserved in species without traffic: nothing is lost, the test resumes when one of them gets traffic again.'],
  finished: ['Finished', 'One allele has a P(best) of 95% or more.'],
};
export const statusBadge = (status) => h('span', { class: `status ${status}`, title: STATUS[status][1] }, STATUS[status][0]);

export const ALLELE_STATE = {
  live: ['has traffic', 'A species carrying it gets traffic.'],
  preserved: ['preserved', 'Carried by species without traffic: kept in the gene pool.'],
  lost: ['no carrier', 'No live species carries it.'],
};

/** Human-readable rule: "device is mobile or tablet · country is DE". */
export function ruleText(p) {
  if (p.id === 'all') return 'Everyone no other population takes';
  const parts = [];
  if (p.rule?.device?.length) parts.push(`device is ${p.rule.device.join(' or ')}`);
  if (p.rule?.country?.length) parts.push(`country is ${p.rule.country.join(' or ')}`);
  return parts.join(' and ') || 'no rule';
}

// ---------- data context ----------

export const DAYS = 30;

async function statsFor(population, extra = {}) {
  const now = Date.now();
  const q = new URLSearchParams({
    population,
    from: `${hourOf(now - (DAYS - 1) * 24 * 3600e3).slice(0, 10)}T00`,
    to: hourOf(now + 3600e3),
    ...extra,
  });
  return api(`stats?${q}`);
}
export const populationStats = (population, extra) => statsFor(population, { group: 'day', ...extra });
export const dimStats = (dim) => statsFor('*', { dim });

/**
 * Everything the screens show, loaded once per render. Statistics are optional: without them (the site is
 * unreachable) the panel still works, with "no data" instead of numbers.
 */
export async function loadContext() {
  const [pool, species, list, stats] = await Promise.all([
    api('pool'),
    api('species?all=1'),
    api('populations'),
    populationStats('*').catch((err) => ({ error: err.message })),
  ]);
  const pops = await Promise.all(list.map((p) => api(`populations/${encodeURIComponent(p.id)}`)));
  const live = species.filter((s) => !s.extinct_at);
  const byId = new Map(species.map((s) => [s.id, s]));
  const base = species.find((s) => s.base);
  const goal = stats.goal ?? 'click:github';

  // Traffic: species with a share somewhere; membership with the share in each population.
  const membership = new Map();
  for (const p of pops) for (const d of p.distribution) (membership.get(d.species_id) ?? membership.set(d.species_id, []).get(d.species_id)).push({ pop: p, share_bp: d.share_bp });
  const traffic = new Set([...membership].filter(([, m]) => m.some((x) => x.share_bp > 0)).map(([id]) => id));

  // Colours: Wildtype is neutral (0); other species keep a slot by id, species with traffic first.
  const isBase = (id) => id === 'control' || id === 'wildtype' || id === base?.id;
  const notBase = (ids) => [...ids].filter((id) => !isBase(id));
  const slots = colorSlots(notBase(traffic), notBase(species.map((s) => s.id)));
  const color = (id) => (isBase(id) ? 0 : slots.get(id) ?? 0);
  const name = (id) => (id === 'control' ? 'Wildtype (before 70.20)' : speciesLabel(byId.get(id) ?? { id }));

  // Genes: arms, P(best), states, status.
  const genes = pool.genes.map((g) => {
    const arms = geneArms(g, stats.alleles, goal);
    const pbest = pBest(arms);
    const states = alleleStates(g, live, traffic);
    const views = arms.reduce((a, x) => a + x.views, 0);
    return { ...g, arms, pbest, states, views, status: geneStatus({ states, pbest, views }) };
  });

  // Species: totals over every population and P(best) between species with views.
  const totals = new Map((stats.totals ?? []).map((t) => [t.id === 'control' && base ? base.id : t.id, t]));
  const speciesPBest = pBest(live.map((s) => ({ key: s.id, views: totals.get(s.id)?.views ?? 0, conversions: totals.get(s.id)?.conversions ?? 0 })));

  const popColor = new Map(pops.filter((p) => p.id !== 'all').map((p, i) => [p.id, (i % 5) + 1]).concat([['all', 0]]));

  return {
    pool, species, live, byId, base, pops, stats, goal, membership, traffic, color, name, genes,
    gene: (n) => genes.find((g) => g.name === n),
    totals, speciesPBest, popColor, days: dayList(DAYS),
  };
}
