// Statistics screen of the control panel (TASK-70.11). Data: GET /api/stats (hourly aggregates from the site
// Worker), GET /api/history (births, extinctions, traffic changes), GET /api/populations/:id.
//
// Colours follow the species, never its rank: slots by species id, species with traffic first (the public /lab/
// page uses the same rule, so a species has one colour on both).

const SLOTS = 5;
const DAY = 24 * 3600 * 1000;
const RANGES = [7, 30, 90];
const state = { days: 30, goal: '', population: '' };

const pct = (x, d = 1) => (x == null || Number.isNaN(x) ? '–' : `${(x * 100).toFixed(d)}%`);
const int = (n) => new Intl.NumberFormat('en').format(n ?? 0);
const hourOf = (ms) => new Date(ms).toISOString().slice(0, 13);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

export function colorSlots(withTraffic, others) {
  const ids = [...new Set([...[...withTraffic].sort(), ...[...others].sort()])];
  return new Map(ids.map((id, i) => [id, (i % SLOTS) + 1]));
}

/** Days [from, to] as "YYYY-MM-DD", oldest first. */
function dayList(days, now = Date.now()) {
  return Array.from({ length: days }, (_, i) => dayOf(now - (days - 1 - i) * DAY));
}

/** Cumulative conversion per species per day: running goal clicks / running views. Null until the first view. */
export function cumulative(series, days, goal) {
  const out = {};
  for (const [sp, byDay] of Object.entries(series ?? {})) {
    let v = 0;
    let c = 0;
    out[sp] = days.map((d) => {
      v += byDay[d]?.view ?? 0;
      c += byDay[d]?.[goal] ?? 0;
      return v > 0 ? { rate: c / v, views: v, conversions: c } : null;
    });
  }
  return out;
}

export async function statsView({ h, api, load, speciesLabel, alleleChip }) {
  const [{ pool, species, byId }, pops] = await Promise.all([load(), api('populations')]);
  if (!pops.length) return [h('div', { class: 'head' }, h('h2', {}, 'Statistics')), h('p', { class: 'muted' }, 'No populations yet.')];
  if (!pops.some((p) => p.id === state.population)) state.population = (pops.find((p) => p.id === 'all') ?? pops[0]).id;
  W = window.innerWidth < 600 ? 380 : 560;
  const now = Date.now();
  const q = new URLSearchParams({ population: state.population, from: hourOf(now - (state.days - 1) * DAY).slice(0, 10) + 'T00', to: hourOf(now + 3600e3), group: 'day' });
  if (state.goal) q.set('goal', state.goal);

  let data;
  try {
    data = await api(`stats?${q}`);
  } catch (err) {
    return [h('div', { class: 'head' }, h('h2', {}, 'Statistics')), h('div', { class: 'card' }, h('p', { class: 'error' }, `Statistics unavailable: ${err.message}`))];
  }
  const [population, history] = await Promise.all([api(`populations/${encodeURIComponent(state.population)}`), api('history?limit=300')]);
  const goal = data.goal;
  const labels = Object.fromEntries(pool.genes.map((g) => [g.name, g.labels]));
  const shares = new Map(population.distribution.filter((d) => d.share_bp > 0).map((d) => [d.species_id, d.share_bp]));
  // The base species (Wildtype) keeps the neutral colour 0; legacy `control` rows (before TASK-70.20) are Wildtype too.
  const isBase = (id) => id === 'control' || id === 'wildtype' || !!byId.get(id)?.base;
  const notBase = (ids) => [...ids].filter((id) => !isBase(id));
  const slots = colorSlots(notBase(shares.keys()), notBase([...species.map((s) => s.id), ...Object.keys(data.species)]));
  const name = (id) => (id === 'control' ? 'Wildtype (before 70.20)' : speciesLabel(byId.get(id) ?? { id }));
  const color = (id) => (isBase(id) ? 0 : slots.get(id) ?? 0);

  const goals = new Set([goal, 'click:github']);
  for (const m of Object.values(data.species)) for (const k of Object.keys(m)) if (k.startsWith('click:')) goals.add(k);

  const controls = h(
    'div',
    { class: 'row filters' },
    h('div', { class: 'seg-ctl', role: 'group', 'aria-label': 'Range' },
      RANGES.map((d) => h('button', { type: 'button', class: d === state.days ? 'on' : 'ghost', onclick: () => ((state.days = d), rerender()) }, `${d} days`))),
    h('label', { class: 'inline' }, 'Goal ',
      h('select', { onchange: (e) => ((state.goal = e.target.value), rerender()) },
        [...goals].sort().map((g) => h('option', { value: g, selected: g === goal }, g.replace('click:', '') + ' click')))),
    pops.length > 1 &&
      h('label', { class: 'inline' }, 'Population ',
        h('select', { onchange: (e) => ((state.population = e.target.value), rerender()) },
          pops.map((p) => h('option', { value: p.id, selected: p.id === state.population }, p.name || p.id)))),
  );

  const totals = data.totals.reduce((a, t) => ({ views: a.views + t.views, conversions: a.conversions + t.conversions }), { views: 0, conversions: 0 });
  const tiles = h('div', { class: 'tiles' },
    tile('Page views', int(totals.views)),
    tile(`${goal.replace('click:', '')} clicks`, int(totals.conversions)),
    tile('Conversion', pct(totals.views ? totals.conversions / totals.views : null, 2)),
    tile('Species with traffic', int(shares.size)));

  function tile(label, value) {
    return h('div', { class: 'card tile' }, h('div', { class: 'muted small' }, label), h('div', { class: 'big' }, value));
  }

  const days = dayList(state.days, now);
  const ids = Object.keys(data.series ?? {}).sort((a, b) => color(a) - color(b) || (a < b ? -1 : 1));
  const legend = h('div', { class: 'legend' }, ids.map((id) => h('span', {}, h('span', { class: `dot c${color(id)}` }), name(id))));

  return [
    h('div', { class: 'head' }, h('h2', {}, 'Statistics'), h('p', { class: 'muted' }, `Hourly aggregates from the site, last ${state.days} days (UTC). Conversion = ${goal} per page view.`)),
    controls,
    tiles,
    h('div', { class: 'card' }, h('h3', {}, 'Allele leaderboard'), leaderboardTable(h, data.leaderboard, labels, alleleChip)),
    h('div', { class: 'cols2' },
      h('div', { class: 'card' }, h('h3', {}, 'Conversion by species'), h('p', { class: 'muted small' }, 'Cumulative over the range: goal clicks so far / views so far.'), legend.cloneNode(true),
        lineChart(h, days, cumulative(data.series, days, goal), ids, color, name)),
      h('div', { class: 'card' }, h('h3', {}, 'Page views by species'), h('p', { class: 'muted small' }, 'Per day: the traffic split as it actually happened.'), legend,
        barChart(h, days, data.series, ids, color, name))),
    h('div', { class: 'cols2' },
      h('div', { class: 'card' }, h('h3', {}, 'Traffic distribution'), distributionHistory(h, population, history, color, name)),
      h('div', { class: 'card' }, h('h3', {}, 'Births, extinctions, genes'), timeline(h, history, color, name))),
  ];
}

let rerender = () => {};
export const onRerender = (fn) => (rerender = fn);

// ---------- leaderboard ----------

function leaderboardTable(h, rows, labels, alleleChip) {
  if (!rows.length) return h('p', { class: 'muted' }, 'No views in this range yet.');
  const max = Math.max(0.01, ...rows.map((r) => r.high ?? 0));
  const x = (v) => `${Math.min(100, (v / max) * 100).toFixed(2)}%`;
  let gene = '';
  return h('div', { class: 'scroll' }, h('table', { class: 'board' },
    // On a phone only gene, allele, rate (with its views) and lift stay.
    h('thead', {}, h('tr', {}, ['Gene', 'Allele', 'Views', 'Shown', 'Conv.', 'Rate', '95% interval', 'Lift'].map((t, i) =>
      h('th', { class: [i >= 2 && i !== 6 ? 'num' : '', [0, 2, 3, 4, 6].includes(i) ? 'hide-sm' : ''].join(' ').trim() }, t)))),
    h('tbody', {}, rows.map((r) => {
      const first = r.gene !== gene;
      gene = r.gene;
      return [first && h('tr', { class: 'gene-sm' }, h('td', { colspan: 8 }, h('code', {}, r.gene))), h('tr', { class: first ? 'first' : '' },
        h('td', { class: 'hide-sm' }, first ? h('code', {}, r.gene) : ''),
        h('td', {}, alleleChip(r.allele), ' ', labels[r.gene]?.[r.allele] || h('span', { class: 'muted' }, r.allele === 0 ? 'default' : '—')),
        h('td', { class: 'num hide-sm' }, int(r.views)),
        h('td', { class: 'num hide-sm' }, int(r.shown)),
        h('td', { class: 'num hide-sm' }, int(r.conversions)),
        h('td', { class: 'num' }, pct(r.rate), h('span', { class: 'show-sm muted small' }, `of ${int(r.views)}`)),
        h('td', { class: 'hide-sm' }, r.rate == null ? h('span', { class: 'muted' }, 'no data') :
          h('div', { class: 'ci', title: `${pct(r.rate)} · 95% interval ${pct(r.low)} – ${pct(r.high)}` },
            h('div', { class: 'axis' }), h('div', { class: 'range', style: `left:${x(r.low)};width:calc(${x(r.high)} - ${x(r.low)})` }), h('div', { class: 'point', style: `left:${x(r.rate)}` }))),
        h('td', { class: 'num' }, r.lift == null ? h('span', { class: 'muted' }, '–') : h('span', { class: r.lift >= 0 ? 'up' : 'down' }, `${r.lift >= 0 ? '▲' : '▼'} ${pct(Math.abs(r.lift), 0)}`)),
      )];
    }))));
}

// ---------- charts (inline SVG, crosshair tooltip) ----------

const SVG = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

// viewBox width: narrower on a phone, so axis text keeps a readable size when the chart scales to the card.
let W = 560;
const H = 220;
const M = { top: 12, right: 64, bottom: 24, left: 44 };

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= v);
}

function frame(h, days, yMax, fmt) {
  const iw = W - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const x = (i) => M.left + (days.length === 1 ? iw / 2 : (i / (days.length - 1)) * iw);
  const y = (v) => M.top + ih - (v / yMax) * ih;
  const ticks = [0, 0.5, 1].map((k) => k * yMax);
  const every = Math.ceil(days.length / 6);
  const g = s('g', { class: 'frame' },
    ticks.map((t) => [s('line', { x1: M.left, x2: W - M.right, y1: y(t), y2: y(t), class: 'grid' }), s('text', { x: M.left - 6, y: y(t) + 4, 'text-anchor': 'end' }, fmt(t))]),
    days.map((d, i) => (i % every === 0 || i === days.length - 1) && s('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, d.slice(5))));
  return { x, y, g, iw, ih };
}

function hover(h, svg, days, x, rows) {
  const wrap = h('div', { class: 'chart' }, svg);
  const tip = h('div', { class: 'tip', hidden: true });
  const line = s('line', { class: 'cross', y1: M.top, y2: H - M.bottom, visibility: 'hidden' });
  svg.append(line);
  const hit = s('rect', { x: M.left - 8, y: 0, width: W - M.left - M.right + 16, height: H, fill: 'transparent' });
  svg.append(hit);
  const leave = () => ((tip.hidden = true), line.setAttribute('visibility', 'hidden'));
  hit.addEventListener('pointerleave', leave);
  hit.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    let i = 0;
    for (let k = 1; k < days.length; k++) if (Math.abs(x(k) - px) < Math.abs(x(i) - px)) i = k;
    line.setAttribute('x1', x(i));
    line.setAttribute('x2', x(i));
    line.setAttribute('visibility', 'visible');
    tip.replaceChildren(h('strong', {}, days[i]), ...rows(i));
    tip.hidden = false;
    const left = (x(i) / W) * box.width;
    tip.style.left = `${Math.min(Math.max(left, 70), box.width - 70)}px`;
  });
  wrap.append(tip);
  return wrap;
}

function lineChart(h, days, cum, ids, color, name) {
  const max = niceMax(Math.max(0, ...ids.flatMap((id) => cum[id]?.map((p) => p?.rate ?? 0) ?? [])));
  const { x, y, g } = frame(h, days, max, (v) => pct(v, v < 0.1 ? 1 : 0));
  const paths = ids.map((id) => {
    const pts = (cum[id] ?? []).map((p, i) => p && [x(i), y(p.rate)]).filter(Boolean);
    if (!pts.length) return null;
    const last = pts.at(-1);
    return s('g', { class: `series c${color(id)}` },
      s('path', { d: pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' '), class: 'line' }),
      s('circle', { cx: last[0], cy: last[1], r: 4, class: 'end' }),
      ids.length <= 4 && s('text', { x: last[0] + 8, y: last[1] + 4, class: 'direct' }, name(id)));
  });
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Cumulative conversion by species' }, g, paths);
  return hover(h, svg, days, x, (i) =>
    ids.filter((id) => cum[id]?.[i]).map((id) => h('div', {}, h('span', { class: `dot c${color(id)}` }), `${name(id)}: ${pct(cum[id][i].rate, 2)} `, h('span', { class: 'muted' }, `(${int(cum[id][i].conversions)}/${int(cum[id][i].views)})`))));
}

function barChart(h, days, series, ids, color, name) {
  const views = (id, d) => series?.[id]?.[d]?.view ?? 0;
  const totals = days.map((d) => ids.reduce((a, id) => a + views(id, d), 0));
  const max = niceMax(Math.max(...totals, 1));
  const { x, y, g, iw } = frame(h, days, max, (v) => int(Math.round(v)));
  const bw = Math.max(2, Math.min(28, iw / days.length - 2));
  const bars = days.map((d, i) => {
    let top = y(0);
    return ids.map((id) => {
      const v = views(id, d);
      if (!v) return null;
      const hgt = y(0) - y(v);
      top -= hgt;
      // 2px surface gap between stacked segments
      return s('rect', { x: x(i) - bw / 2, y: top + 1, width: bw, height: Math.max(1, hgt - 2), rx: 2, class: `bar c${color(id)}` });
    });
  });
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Page views by species per day' }, g, bars);
  return hover(h, svg, days, x, (i) =>
    [...ids.filter((id) => views(id, days[i])).map((id) => h('div', {}, h('span', { class: `dot c${color(id)}` }), `${name(id)}: ${int(views(id, days[i]))}`)),
      h('div', { class: 'muted' }, `total ${int(totals[i])}`)]);
}

// ---------- distribution and events ----------

function stack(h, rows, color, name) {
  return h('div', { class: 'stack thin' }, rows.filter((r) => r.share_bp > 0).sort((a, b) => (a.species_id < b.species_id ? -1 : 1)).map((r) =>
    h('div', { class: `seg c${color(r.species_id)}`, style: `flex:${r.share_bp} 1 0`, title: `${name(r.species_id)}: ${pct(r.share_bp / 10000, 1)}` }, r.share_bp >= 1500 ? `${pct(r.share_bp / 10000, 0)}` : '')));
}

function distributionHistory(h, population, history, color, name) {
  const changes = history.filter((e) => e.event === 'distribution.set' && e.population_id === population.id).slice(0, 8);
  const now = population.distribution;
  return [
    h('div', { class: 'muted small' }, `Now · version ${population.version}`),
    stack(h, now, color, name),
    h('div', { class: 'legend' }, now.filter((r) => r.share_bp > 0).sort((a, b) => (a.species_id < b.species_id ? -1 : 1)).map((r) => h('span', {}, h('span', { class: `dot c${color(r.species_id)}` }), `${name(r.species_id)} ${pct(r.share_bp / 10000, 0)}`))),
    changes.length > 0 && h('div', { class: 'muted small', style: 'margin-top:.5rem' }, 'Earlier changes'),
    h('ul', { class: 'changes' }, changes.slice(1).map((e) => h('li', {}, h('span', { class: 'muted small when' }, e.at.slice(0, 16).replace('T', ' ')), stack(h, e.detail, color, name)))),
  ];
}

const EVENTS = {
  'species.created': ['＋', 'born'],
  'species.approved': ['✓', 'approved'],
  'species.extinct': ['✕', 'extinct'],
  'gene.created': ['◆', 'gene added'],
  'gene.alleles_added': ['◆', 'alleles added'],
  'gene.removed': ['◇', 'gene removed'],
};

function timeline(h, history, color, name) {
  const list = history.filter((e) => EVENTS[e.event]).slice(0, 25);
  if (!list.length) return h('p', { class: 'muted' }, 'Nothing has happened yet.');
  return h('ul', { class: 'events' }, list.map((e) => {
    const [icon, what] = EVENTS[e.event];
    const subject = e.species_id ? [h('span', { class: `dot c${color(e.species_id)}` }), h('strong', {}, name(e.species_id))] : h('code', {}, e.detail?.name ?? e.detail?.gene ?? '');
    return h('li', { class: e.event.replace('.', '-') }, h('span', { class: 'icon', 'aria-hidden': 'true' }, icon), h('span', {}, subject, ` ${what}`), h('span', { class: 'muted small' }, e.at.slice(0, 16).replace('T', ' ')));
  }));
}
