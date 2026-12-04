// Populations (TASK-70.21): the map of populations, the list, a page per population with its definition and
// species, and an edit mode for the traffic split. Populations are exclusive: a visitor belongs to the first
// population whose rule matches (by priority), `all` takes everyone else. Their rules overlap; the map shows how much.

import { barChart, cumulative, distributionHistory, int, lineChart, pct, setChartWidth, timeline } from './charts.js';
import { api, closeModal, dimStats, fail, h, isDraft, modal, populationStats, ruleText, send, speciesLabel, toast } from './ui.js';
import { eulerLayout, intersections, letter, ruleSizes } from './model.js';
import { speciesTag } from './species.js';

const DEVICES = ['mobile', 'tablet', 'desktop'];

/** replaceChildren without the `false` and null of conditional children. */
const fill = (el, ...children) => el.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false));

export async function populationsView(ctx, { refresh }) {
  const order = ctx.pops.map((p) => p.id);
  return [
    h('div', { class: 'head row' },
      h('div', {}, h('h2', {}, 'Populations'),
        h('p', { class: 'muted' }, 'A population is a group of visitors with its own traffic split between species. A visitor belongs to the first population whose rule matches; All visitors takes everyone else.')),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', onclick: () => newPopulation({ refresh }) }, '+ New population')),
    await mapCard(ctx, order),
    h('div', { class: 'grid pop-grid' }, ctx.pops.map((p, i) => popTile(ctx, p, i))),
  ];
}

function shareBar(ctx, distribution) {
  const rows = distribution.filter((d) => d.share_bp > 0).sort((a, b) => ctx.color(a.species_id) - ctx.color(b.species_id));
  if (!rows.length) return h('div', { class: 'stack thin empty' }, h('span', { class: 'muted small' }, 'no traffic split yet: visitors see Wildtype'));
  return h('div', { class: 'stack thin' }, rows.map((d) =>
    h('div', { class: `seg c${ctx.color(d.species_id)}`, style: `flex:${d.share_bp} 1 0`, title: `${ctx.name(d.species_id)}: ${pct(d.share_bp / 10000, 1)}` },
      d.share_bp >= 1500 ? `${ctx.name(d.species_id)} ${pct(d.share_bp / 10000, 0)}` : '')));
}

function popTile(ctx, p, i) {
  const members = p.distribution.length;
  return h('a', { href: `#populations/${p.id}`, class: `card pop-tile p${ctx.popColor.get(p.id)}` },
    h('div', { class: 'row' }, h('span', { class: `pop-swatch p${ctx.popColor.get(p.id)}` }), h('h3', {}, p.name || p.id),
      h('span', { class: 'spacer' }), h('span', { class: 'muted small' }, p.id === 'all' ? 'last' : `#${i + 1} by priority`)),
    h('p', { class: 'rule' }, ruleText(p)),
    shareBar(ctx, p.distribution),
    h('div', { class: 'muted small' }, `${members} species · version ${p.version}`));
}

// ---------- map ----------

async function mapCard(ctx, order) {
  const others = ctx.pops.filter((p) => p.id !== 'all');
  let counts = {};
  let error = null;
  try {
    const data = await dimStats('match');
    for (const byValue of Object.values(data.species ?? {})) for (const [value, m] of Object.entries(byValue)) counts[value] = (counts[value] ?? 0) + (m.view ?? 0);
  } catch (err) {
    error = err.message;
  }
  // Only the populations that exist now.
  const known = new Set(others.map((p) => p.id));
  const cleaned = {};
  for (const [key, n] of Object.entries(counts)) {
    const ids = key === 'none' ? [] : key.split('+').filter((id) => known.has(id));
    const k = ids.length ? ids.join('+') : 'none';
    cleaned[k] = (cleaned[k] ?? 0) + n;
  }
  const list = intersections(cleaned, order);
  const total = list.reduce((a, x) => a + x.views, 0);
  const { sizes, pair } = ruleSizes(list);
  // A narrower canvas on a phone, so the labels keep a readable size when the SVG scales down.
  const narrow = window.innerWidth < 600;
  const W = narrow ? 420 : 900;
  const H = narrow ? 340 : 380;
  const sets = others.map((p) => ({ id: p.id, size: sizes.get(p.id) ?? 0 }));
  const circles = total > 0 ? eulerLayout(sets.filter((s) => s.size > 0), pair, total, W, H) : [];
  const byId = new Map(ctx.pops.map((p) => [p.id, p]));
  const label = (id) => byId.get(id)?.name || id;

  return h('div', { class: 'card map-card' },
    h('div', { class: 'row' }, h('h3', {}, 'Map of populations'), h('span', { class: 'spacer' }), h('span', { class: 'muted small' }, `page views, last 30 days · ${int(total)} in total`)),
    h('p', { class: 'muted small' }, 'The canvas is all traffic. Each circle is the visitors a rule matches, its area in proportion. Where rules overlap, the visitors go to the population with the higher priority: the overlap takes its colour.'),
    error ? h('p', { class: 'error' }, `Statistics unavailable: ${error}`)
      : circles === null ? h('p', { class: 'muted' }, 'More than three populations: see the intersections below.')
        : eulerSvg(ctx, circles, list, total, W, H, label, order),
    total > 0 && h('div', { class: 'upset' }, h('div', { class: 'muted small' }, 'Intersections of rules'),
      list.map((x) => h('div', { class: 'upset-row' },
        h('span', { class: 'sets' }, x.ids.length ? x.ids.map((id) => h('span', { class: `pop-pill p${ctx.popColor.get(id)}` }, label(id))) : h('span', { class: 'pop-pill p0' }, 'no rule matches')),
        h('span', { class: 'bar-cell' }, h('span', { class: `bar p${ctx.popColor.get(x.owner)}`, style: `width:${((x.views / total) * 100).toFixed(1)}%` })),
        h('span', { class: 'num' }, `${pct(x.views / total, 0)}`),
        h('span', { class: 'muted small owner' }, `→ ${label(x.owner)}`)))));
}

const SVGNS = 'http://www.w3.org/2000/svg';
function sv(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

function eulerSvg(ctx, circles, list, total, W, H, label, order) {
  const rank = new Map(order.map((id, i) => [id, i]));
  const byRank = [...circles].sort((a, b) => rank.get(b.id) - rank.get(a.id)); // lowest priority first, the winner on top
  const share = (ids) => list.filter((x) => ids.every((id) => x.ids.includes(id))).reduce((a, x) => a + x.views, 0) / total;
  const defs = sv('defs', {}, circles.map((c) => sv('clipPath', { id: `clip-${c.id}` }, sv('circle', { cx: c.x, cy: c.y, r: c.r }))));
  const nodes = [
    sv('rect', { x: 1, y: 1, width: W - 2, height: H - 2, rx: 18, class: 'canvas' }),
    sv('text', { x: 18, y: 30, class: 'canvas-label' }, `all · ${pct((list.find((x) => x.key === 'none')?.views ?? 0) / total, 0)} match no rule`),
  ];
  for (const c of byRank) nodes.push(sv('circle', { cx: c.x, cy: c.y, r: c.r, class: `area p${ctx.popColor.get(c.id)}` }));
  // Overlaps: the lower-priority circle clipped by the higher one, painted in the owner's colour.
  for (let i = 0; i < circles.length; i++)
    for (let j = 0; j < circles.length; j++) {
      const [a, b] = [circles[i], circles[j]];
      if (a === b || rank.get(a.id) > rank.get(b.id)) continue; // a wins
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d >= a.r + b.r) continue;
      nodes.push(sv('circle', { cx: b.x, cy: b.y, r: b.r, 'clip-path': `url(#clip-${a.id})`, class: `overlap p${ctx.popColor.get(a.id)}` }));
      // label at the middle of the lens
      const ux = (b.x - a.x) / d;
      const uy = (b.y - a.y) / d;
      const mx = a.x + ux * (a.r - (a.r + b.r - d) / 2);
      const my = a.y + uy * (a.r - (a.r + b.r - d) / 2);
      nodes.push(sv('text', { x: mx, y: my + 5, class: 'lens-label', 'text-anchor': 'middle' }, pct(share([a.id, b.id]), 0)));
    }
  for (const c of circles)
    nodes.push(sv('g', { class: 'circle-label' },
      sv('text', { x: c.x, y: c.y - c.r - 8 < 16 ? c.y + c.r + 18 : c.y - c.r - 8, 'text-anchor': 'middle', class: 'name' }, `${label(c.id)} · ${pct(share([c.id]), 0)}`)));
  return h('div', { class: 'map' }, sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Map of populations' }, defs, nodes));
}

// ---------- new population ----------

function ruleFields(p = {}) {
  const devices = new Set(p.rule?.device ?? []);
  return [
    h('fieldset', { class: 'devices' }, h('legend', {}, 'Device'),
      DEVICES.map((d) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'device', value: d, checked: devices.has(d) }), d))),
    h('label', {}, 'Countries (ISO codes, comma-separated)', h('input', { name: 'country', placeholder: 'e.g. DE, AT, CH', value: (p.rule?.country ?? []).join(', ') })),
    h('label', {}, 'Priority (lower wins an overlap)', h('input', { name: 'priority', type: 'number', min: 0, max: 999999, value: p.priority ?? 100 })),
  ];
}

function readRule(form) {
  const f = new FormData(form);
  const rule = {};
  const device = f.getAll('device');
  if (device.length) rule.device = device;
  const country = String(f.get('country') ?? '').split(/[\s,;]+/).filter(Boolean).map((c) => c.toUpperCase());
  if (country.length) rule.country = country;
  return { rule, priority: Number(f.get('priority')) };
}

function newPopulation({ refresh }) {
  const form = h('form', { class: 'stack-form', onsubmit: async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    try {
      const p = await send('populations', 'POST', { id: f.get('id'), name: f.get('name'), ...readRule(form) });
      toast(`${p.name || p.id} created. Add species to give it a traffic split.`);
      closeModal();
      location.hash = `#populations/${p.id}`;
      refresh();
    } catch (err) {
      fail(err);
    }
  } },
    h('p', { class: 'muted' }, 'Visitors matching the rule leave All visitors and get this population’s split. Conditions are joined by AND, values in a list by OR.'),
    h('label', {}, 'Id', h('input', { name: 'id', required: true, pattern: '[a-z0-9][a-z0-9-]*', placeholder: 'e.g. mobile' })),
    h('label', {}, 'Name', h('input', { name: 'name', placeholder: 'e.g. Mobile users' })),
    ruleFields(),
    h('div', { class: 'row' }, h('span', { class: 'spacer' }), h('button', { type: 'button', class: 'ghost', onclick: closeModal }, 'Cancel'), h('button', { type: 'submit' }, 'Create')));
  modal('New population', form, { wide: false });
}

// ---------- population page ----------

export async function populationPage(ctx, id, { openSpecies, refresh }) {
  const p = ctx.pops.find((x) => x.id === id);
  if (!p) return [h('p', { class: 'error' }, `No population ${id}.`), h('a', { href: '#populations' }, '← Populations')];
  const index = ctx.pops.indexOf(p);
  return [
    h('a', { href: '#populations', class: 'muted back' }, '← Populations'),
    h('div', { class: 'head row' }, h('span', { class: `pop-swatch big p${ctx.popColor.get(p.id)}` }),
      h('div', {}, h('h2', {}, p.name || p.id), h('p', { class: 'muted' }, h('code', {}, p.id), ` · version ${p.version}`))),
    definition(ctx, p, index, { refresh }),
    speciesBlock(ctx, p, { openSpecies, refresh }),
    await popStats(ctx, p),
  ];
}

function definition(ctx, p, index, { refresh }) {
  const card = h('div', { class: 'card' });
  const view = () => fill(card, 
    h('div', { class: 'row' }, h('h3', {}, 'Who belongs here'), h('span', { class: 'spacer' }),
      p.id !== 'all' && h('button', { type: 'button', class: 'ghost small', onclick: edit }, '✎ Edit')),
    h('dl', { class: 'facts wide' },
      h('div', {}, h('dt', {}, 'Rule'), h('dd', {}, ruleText(p))),
      h('div', {}, h('dt', {}, 'Priority'), h('dd', {}, p.id === 'all' ? 'always last' : `${p.priority} · tried ${index + 1}${['st', 'nd', 'rd'][index] ?? 'th'}`)),
      h('div', {}, h('dt', {}, 'Goal'), h('dd', {}, `${ctx.goal} (one goal for the demo)`))),
    p.id === 'all' && h('p', { class: 'muted small' }, 'Built in: it cannot be deleted and always contains Wildtype.'));
  const edit = () => {
    const form = h('form', { class: 'stack-form', onsubmit: async (e) => {
      e.preventDefault();
      try {
        await send(`populations/${p.id}`, 'PATCH', { name: new FormData(form).get('name'), ...readRule(form) });
        toast('Saved. The site follows within a minute.');
        refresh();
      } catch (err) {
        fail(err);
      }
    } },
      h('label', {}, 'Name', h('input', { name: 'name', value: p.name || '' })),
      ruleFields(p),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'ghost danger', onclick: async () => {
          if (!confirm(`Delete population ${p.name || p.id}? Its visitors go to the next matching population or All visitors.`)) return;
          try {
            await api(`populations/${p.id}`, { method: 'DELETE' });
            toast(`${p.id} deleted`);
            location.hash = '#populations';
          } catch (err) {
            fail(err);
          }
        } }, 'Delete population'),
        h('span', { class: 'spacer' }), h('button', { type: 'button', class: 'ghost', onclick: view }, 'Cancel'), h('button', { type: 'submit' }, 'Save')));
    fill(card, h('h3', {}, 'Who belongs here'), form);
  };
  view();
  return card;
}

/** Species block: compact tiles and the share bar; ✎ unlocks sliders, removal, “+” and Save. */
function speciesBlock(ctx, p, { openSpecies, refresh }) {
  const card = h('div', { class: 'card species-block' });
  const original = p.distribution.map((d) => ({ id: d.species_id, pct: d.share_bp / 100 }));
  let rows = original.map((r) => ({ ...r }));
  let editing = false;

  const total = () => Math.round(rows.reduce((a, r) => a + r.pct, 0) * 100) / 100;
  const protectedId = (id) => p.id === 'all' && id === ctx.base?.id;

  function draw() {
    const sum = total();
    const candidates = ctx.live.filter((s) => !rows.some((r) => r.id === s.id));
    fill(card, 
      h('div', { class: 'row' }, h('h3', {}, 'Species'), h('span', { class: 'muted small' }, `${rows.length} members`), h('span', { class: 'spacer' }),
        editing ? h('span', { class: `sum${sum === 100 ? '' : ' bad'}` }, `${sum}%`) : h('button', { type: 'button', class: 'ghost small', onclick: () => ((editing = true), draw()) }, '✎ Edit')),
      h('div', { class: 'compact-grid' },
        rows.map((r) => {
          const s = ctx.byId.get(r.id);
          const locked = isDraft(s);
          return h('div', { class: `compact${editing ? ' editing' : ''}`, onclick: () => !editing && openSpecies(r.id) },
            h('div', { class: 'row' }, h('span', { class: `dot c${ctx.color(r.id)}` }), h('strong', {}, speciesLabel(s ?? { id: r.id })),
              h('span', { class: 'spacer' }),
              editing && !protectedId(r.id) && h('button', { type: 'button', class: 'ghost icon small', title: 'Remove from this population (the species stays alive)', onclick: () => ((rows = rows.filter((x) => x !== r)), draw()) }, '✕')),
            h('div', { class: 'row small' }, s && speciesTag(s),
              s && h('code', { class: 'dna', title: ctx.genes.map((g) => `${g.name} ${letter(s.genotype[g.name] ?? 0)}`).join(', ') }, ctx.genes.map((g) => letter(s.genotype[g.name] ?? 0)).join('')),
              h('span', { class: 'spacer' }), h('span', { class: 'num share' }, `${r.pct}%`)),
            editing && h('div', { class: 'slider' },
              h('input', { type: 'range', min: 0, max: 100, step: 1, value: r.pct, disabled: locked, title: locked ? 'Approve this species first' : null,
                oninput: (e) => ((r.pct = Number(e.target.value)), update()) }),
              h('input', { type: 'number', min: 0, max: 100, step: 0.01, value: r.pct, disabled: locked,
                oninput: (e) => ((r.pct = Math.round(Number(e.target.value || 0) * 100) / 100), update()) })));
        }),
        editing && candidates.length > 0 && h('div', { class: 'compact add' },
          h('label', {}, '+ Add a species',
            h('select', { onchange: (e) => e.target.value && ((rows = [...rows, { id: e.target.value, pct: 0 }]), draw()) },
              h('option', { value: '' }, 'choose…'), candidates.map((s) => h('option', { value: s.id }, `${speciesLabel(s)}${isDraft(s) ? ' (draft)' : ''}`)))))),
      h('div', { class: 'bar-wrap' }, shareBar(ctx, rows.map((r) => ({ species_id: r.id, share_bp: Math.round(r.pct * 100) })))),
      editing && h('div', { class: 'row' },
        h('span', { class: 'muted small' }, 'Removing a species takes it out of this population only. Shares must add up to 100%.'),
        h('span', { class: 'spacer' }),
        h('button', { type: 'button', class: 'ghost', onclick: () => ((rows = original.map((r) => ({ ...r }))), (editing = false), draw()) }, 'Cancel'),
        h('button', { type: 'button', disabled: sum !== 100, onclick: save }, 'Save')),
    );
  }
  function update() {
    // keep sliders, numbers and bar in step without rebuilding the inputs being dragged
    const sum = total();
    const sumEl = card.querySelector('.sum');
    if (sumEl) (sumEl.textContent = `${sum}%`), sumEl.classList.toggle('bad', sum !== 100);
    card.querySelectorAll('.compact:not(.add)').forEach((el, i) => {
      el.querySelector('.share').textContent = `${rows[i].pct}%`;
      const [range, number] = el.querySelectorAll('input');
      if (document.activeElement !== range) range.value = rows[i].pct;
      if (document.activeElement !== number) number.value = rows[i].pct;
    });
    card.querySelector('.bar-wrap').replaceChildren(shareBar(ctx, rows.map((r) => ({ species_id: r.id, share_bp: Math.round(r.pct * 100) }))));
    const btn = [...card.querySelectorAll('button')].find((b) => b.textContent === 'Save');
    if (btn) btn.disabled = sum !== 100;
  }
  async function save() {
    try {
      const snap = await send(`populations/${p.id}/distribution`, 'PUT', Object.fromEntries(rows.map((r) => [r.id, r.pct])));
      toast(`Published version ${snap.version}. The site follows within a minute.`);
      refresh();
    } catch (err) {
      fail(err);
    }
  }
  draw();
  return card;
}

async function popStats(ctx, p) {
  setChartWidth(window.innerWidth < 600 ? 380 : 560);
  let data;
  try {
    data = await populationStats(p.id);
  } catch (err) {
    return h('div', { class: 'card' }, h('p', { class: 'error' }, `Statistics unavailable: ${err.message}`));
  }
  const history = await api('history?limit=300').catch(() => []);
  const ids = Object.keys(data.series ?? {}).sort((a, b) => ctx.color(a) - ctx.color(b) || (a < b ? -1 : 1));
  const legend = h('div', { class: 'legend' }, ids.map((id) => h('span', {}, h('span', { class: `dot c${ctx.color(id)}` }), ctx.name(id))));
  const t = data.totals.reduce((a, x) => ({ views: a.views + x.views, conversions: a.conversions + x.conversions }), { views: 0, conversions: 0 });
  const tile = (label, value) => h('div', { class: 'card tile' }, h('div', { class: 'muted small' }, label), h('div', { class: 'big' }, value));
  return [
    h('h3', { class: 'section' }, 'Last 30 days in this population'),
    h('div', { class: 'tiles' }, tile('Page views', int(t.views)), tile(`${ctx.goal.replace('click:', '')} clicks`, int(t.conversions)),
      tile('Conversion', pct(t.views ? t.conversions / t.views : null, 2))),
    h('div', { class: 'cols2' },
      h('div', { class: 'card' }, h('h3', {}, 'Conversion by species'), h('p', { class: 'muted small' }, 'Cumulative: conversions so far / views so far.'), legend.cloneNode(true),
        lineChart(h, ctx.days, cumulative(data.series, ctx.days, data.goal), ids, ctx.color, ctx.name)),
      h('div', { class: 'card' }, h('h3', {}, 'Page views by species'), h('p', { class: 'muted small' }, 'Per day: the split as it actually happened.'), legend,
        barChart(h, ctx.days, data.series, ids, ctx.color, ctx.name))),
    h('div', { class: 'cols2' },
      h('div', { class: 'card' }, h('h3', {}, 'Traffic split over time'), distributionHistory(h, p, history, ctx.color, ctx.name)),
      h('div', { class: 'card' }, h('h3', {}, 'Births, extinctions, genes'), timeline(h, history, ctx.color, ctx.name))),
  ];
}
