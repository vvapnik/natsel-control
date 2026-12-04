// Species screen and species modal (TASK-70.21). A species is one combination of alleles, one per gene:
// the genes are drawn inside the species tile, so the nesting is visible.

import { barChart, cumulative, int, lineChart, pct, setChartWidth } from './charts.js';
import { alleleChip, api, fail, h, isDraft, modal, closeModal, send, speciesLabel, toast } from './ui.js';
import { letter } from './model.js';

export function speciesView(ctx, { openGene, openSpecies, refresh }) {
  const showExtinct = location.hash.includes('extinct');
  const list = [...(showExtinct ? ctx.species : ctx.live)].sort((a, b) =>
    (b.base ?? 0) - (a.base ?? 0) || Number(ctx.traffic.has(b.id)) - Number(ctx.traffic.has(a.id)) || (a.created_at < b.created_at ? -1 : 1));
  return [
    h('div', { class: 'head row' },
      h('div', {}, h('h2', {}, 'Species'),
        h('p', { class: 'muted' }, 'A species is one version of the site: one allele of every gene. Populations split their traffic between species.')),
      h('span', { class: 'spacer' }),
      h('a', { href: showExtinct ? '#species' : '#species/extinct', class: 'muted' }, showExtinct ? 'Hide extinct' : 'Show extinct'),
      h('button', { type: 'button', onclick: () => newSpecies(ctx, { refresh }) }, '+ New species')),
    h('div', { class: 'grid species-grid' }, list.map((s) => speciesTile(ctx, s, { openGene, openSpecies }))),
  ];
}

export function speciesTag(s) {
  if (s.base) return h('span', { class: 'tag base', title: 'The base species: every allele A. Visitors see it whenever something fails. It cannot go extinct.' }, 'base species');
  if (s.extinct_at) return h('span', { class: 'tag extinct' }, 'extinct');
  if (isDraft(s)) return h('span', { class: 'tag draft' }, 'draft');
  return null;
}

function speciesTile(ctx, s, { openGene, openSpecies }) {
  const t = ctx.totals.get(s.id);
  const p = ctx.speciesPBest.get(s.id);
  const pops = (ctx.membership.get(s.id) ?? []).filter((m) => m.share_bp > 0);
  return h('div', { class: `card species-tile${s.base ? ' base' : ''}${s.extinct_at ? ' extinct' : ''}`, role: 'button', tabindex: 0,
    onclick: () => openSpecies(s.id), onkeydown: (e) => e.key === 'Enter' && e.target === e.currentTarget && openSpecies(s.id) },
    h('div', { class: 'row' }, h('span', { class: `dot c${ctx.color(s.id)}` }), h('h3', {}, speciesLabel(s)), h('span', { class: 'spacer' }), speciesTag(s)),
    h('ul', { class: 'nested-genes' }, ctx.genes.map((g) => {
      const a = s.genotype[g.name] ?? 0;
      return h('li', {}, h('button', { type: 'button', class: 'gene-chip', title: `${g.name}: ${letter(a)} · ${g.labels[a] || ''}`,
        onclick: (e) => (e.stopPropagation(), openGene(g.name)) }, h('code', {}, g.name), alleleChip(a)));
    })),
    h('dl', { class: 'facts' },
      h('div', {}, h('dt', {}, 'Lives in'), h('dd', {}, pops.length
        ? pops.map((m) => h('span', { class: `pop-pill p${ctx.popColor.get(m.pop.id)}` }, `${m.pop.name || m.pop.id} ${pct(m.share_bp / 10000, 0)}`))
        : h('span', { class: 'muted' }, 'no traffic'))),
      h('div', {}, h('dt', {}, 'Views'), h('dd', {}, t ? int(t.views) : '–')),
      h('div', {}, h('dt', {}, 'Conversion'), h('dd', {}, t ? pct(t.rate) : '–')),
      h('div', {}, h('dt', {}, 'P(best)'), h('dd', {}, p == null ? '–' : pct(p, 0)))));
}

// ---------- species modal ----------

export function openSpeciesModal(ctx, id, { openGene, refresh }) {
  const s = ctx.byId.get(id);
  if (!s) return;
  modal(speciesLabel(s), speciesDetails(ctx, s, { openGene, refresh }));
}

async function speciesDetails(ctx, s, { openGene, refresh }) {
  setChartWidth(window.innerWidth < 600 ? 380 : 560);
  const history = await api(`species/${encodeURIComponent(s.id)}/history`).catch(() => []);
  const parent = s.parent_id && ctx.byId.get(s.parent_id);
  const children = ctx.species.filter((x) => x.parent_id === s.id);
  const t = ctx.totals.get(s.id);
  const series = ctx.stats.series ?? {};
  const own = { [s.id]: series[s.id] ?? (s.base ? series.control : undefined) ?? {} };
  const pops = ctx.membership.get(s.id) ?? [];
  const act = async (path, msg) => {
    try {
      await send(`species/${encodeURIComponent(s.id)}/${path}`, 'POST', {});
      toast(msg);
      closeModal();
      refresh();
    } catch (err) {
      fail(err);
    }
  };
  return [
    h('div', { class: 'row' }, h('span', { class: `dot c${ctx.color(s.id)}` }), h('code', { class: 'muted' }, s.id), speciesTag(s), h('span', { class: 'spacer' }),
      isDraft(s) && h('button', { type: 'button', onclick: () => act('approve', `${speciesLabel(s)} approved. Give it traffic in a population.`) }, 'Approve'),
      !s.extinct_at && !s.base && h('button', { type: 'button', class: 'ghost', onclick: () => confirm(`Make ${speciesLabel(s)} extinct? It leaves every population for good.`) && act('extinct', `${speciesLabel(s)} is extinct`) }, 'Extinct')),
    s.base && h('p', { class: 'notice' }, 'Wildtype is the base species: every gene shows allele A. Whenever the site cannot pick a species (no snapshot, no secret, a bot, an error), visitors see Wildtype and their statistics count here.'),
    h('div', { class: 'tiles' },
      tile('Views', t ? int(t.views) : '–'), tile('Conversions', t ? int(t.conversions) : '–'),
      tile('Conversion', t ? pct(t.rate, 2) : '–'), tile('P(best)', ctx.speciesPBest.get(s.id) == null ? '–' : pct(ctx.speciesPBest.get(s.id), 0))),
    h('div', { class: 'cols2' },
      h('div', { class: 'card flat' }, h('h3', {}, 'Genotype'),
        h('table', { class: 'genotype' }, h('tbody', {}, ctx.genes.map((g) => {
          const a = s.genotype[g.name] ?? 0;
          return h('tr', { class: 'link', onclick: () => openGene(g.name) }, h('td', {}, h('code', {}, g.name)), h('td', {}, alleleChip(a)), h('td', {}, g.labels[a] || '—'));
        })))),
      h('div', { class: 'card flat' }, h('h3', {}, 'Populations'),
        pops.length
          ? h('ul', { class: 'plain' }, pops.map((m) => h('li', {}, h('a', { href: `#populations/${m.pop.id}`, onclick: closeModal }, m.pop.name || m.pop.id), ` · ${pct(m.share_bp / 10000, 1)} of its traffic`)))
          : h('p', { class: 'muted' }, 'Not a member of any population.'),
        h('h3', { style: 'margin-top:.75rem' }, 'Lineage'),
        h('p', {}, parent ? ['Child of ', h('strong', {}, speciesLabel(parent))] : 'No parent.'),
        children.length > 0 && h('p', {}, 'Children: ', children.map((c) => speciesLabel(c)).join(', ')))),
    h('div', { class: 'cols2' },
      h('div', { class: 'card flat' }, h('h3', {}, 'Conversion over time'), h('p', { class: 'muted small' }, 'Cumulative, all populations.'),
        lineChart(h, ctx.days, cumulative(own, ctx.days, ctx.goal), [s.id], ctx.color, ctx.name)),
      h('div', { class: 'card flat' }, h('h3', {}, 'Views per day'), barChart(h, ctx.days, own, [s.id], ctx.color, ctx.name))),
    h('div', { class: 'card flat' }, h('h3', {}, 'History'),
      history.length
        ? h('ul', { class: 'events' }, history.slice().reverse().map((e) => h('li', {}, h('span', { class: 'icon' }, '•'), h('span', {}, e.event.replace('species.', '').replace('.', ' ')), h('span', { class: 'muted small' }, e.at.slice(0, 16).replace('T', ' ')))))
        : h('p', { class: 'muted' }, 'No events.')),
  ];
}

function tile(label, value) {
  return h('div', { class: 'card tile' }, h('div', { class: 'muted small' }, label), h('div', { class: 'big' }, value));
}

// ---------- new species ----------

function newSpecies(ctx, { refresh }) {
  const selects = new Map();
  const parent = h('select', { name: 'parent_id' }, h('option', { value: '' }, '— none —'), ctx.live.map((s) => h('option', { value: s.id, selected: s.base }, speciesLabel(s))));
  const sync = () => {
    const p = ctx.byId.get(parent.value);
    for (const [g, sel] of selects) sel.value = String(p?.genotype[g] ?? 0);
  };
  parent.onchange = sync;
  const form = h('form', { class: 'stack-form', onsubmit: async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const alleles = Object.fromEntries([...selects].map(([g, sel]) => [g, Number(sel.value)]));
    try {
      const s = await send('species', 'POST', { name: f.get('name'), parent_id: f.get('parent_id') || null, alleles });
      toast(`Draft ${speciesLabel(s)} created. Approve it, then add it to a population.`);
      closeModal();
      refresh();
    } catch (err) {
      fail(err);
    }
  } },
    h('p', { class: 'muted' }, 'Start from a parent and change a few genes. A new species is a draft: approve it before it can get traffic.'),
    h('label', {}, 'Name', h('input', { name: 'name', placeholder: 'e.g. landing-short-lead', required: true })),
    h('label', {}, 'Parent', parent),
    h('div', { class: 'gene-picks' }, ctx.genes.map((g) => {
      const sel = h('select', {}, g.labels.map((l, i) => h('option', { value: i }, `${letter(i)} · ${l || '—'}`)));
      selects.set(g.name, sel);
      return h('label', {}, h('code', {}, g.name), sel);
    })),
    h('div', { class: 'row' }, h('span', { class: 'spacer' }), h('button', { type: 'button', class: 'ghost', onclick: closeModal }, 'Cancel'), h('button', { type: 'submit' }, 'Create draft')));
  sync();
  modal('New species', form, { wide: false });
}
