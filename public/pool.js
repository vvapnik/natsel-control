// Gene Pool screen and gene modal (TASK-70.21). A gene is an A/B(/C/D) test; its alleles are the variants.
// No species here: the gene is the unit people know from A/B testing. Species show up only inside the modal.

import { barChart, cumulative, int, leaderboardTable, lineChart, pct, setChartWidth } from './charts.js';
import { ALLELE_STATE, alleleChip, dimStats, h, modal, statusBadge } from './ui.js';
import { letter } from './model.js';

const ORDER = { active: 0, suspended: 1, pending: 2, finished: 3 };

export function poolView(ctx, { openSpecies }) {
  const counts = ctx.genes.reduce((m, g) => ((m[g.status] = (m[g.status] ?? 0) + 1), m), {});
  const genes = [...ctx.genes].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name));
  return [
    h('div', { class: 'head' },
      h('h2', {}, 'Gene Pool'),
      h('p', { class: 'muted' }, 'Every gene is an A/B test: its alleles A, C, G, T are the variants. ',
        `P(best) is the chance that an allele converts best (goal: ${ctx.goal.replace('click:', '')} click, last 30 days).`),
      h('div', { class: 'row legend-status' }, Object.keys(ORDER).map((s) => counts[s] && h('span', {}, statusBadge(s), ` ${counts[s]}`)))),
    ctx.stats.error && h('div', { class: 'card notice' }, `Statistics unavailable (${ctx.stats.error}): P(best) and views are missing.`),
    genes.length
      ? h('div', { class: 'grid' }, genes.map((g) => geneTile(ctx, g, () => openGene(ctx, g.name, { openSpecies }))))
      : h('p', { class: 'muted' }, 'No genes yet. They are registered by the site’s deploy pipeline.'),
  ];
}

/** P(best) bar: one segment per allele with data, sums to 100%. */
export function pbestBar(g, { big = false } = {}) {
  const parts = g.arms.filter((a) => g.pbest.get(a.key) != null);
  if (!parts.length) {
    const seen = g.arms.filter((a) => a.views > 0).map((a) => letter(a.key));
    return h('div', { class: `pbest empty${big ? ' big' : ''}` }, seen.length ? `only ${seen.join(', ')} has views so far: nothing to compare yet` : 'no data yet');
  }
  return h('div', { class: `pbest${big ? ' big' : ''}`, role: 'img', 'aria-label': parts.map((a) => `${letter(a.key)} ${pct(g.pbest.get(a.key), 0)}`).join(', ') },
    parts.map((a) => {
      const p = g.pbest.get(a.key);
      return h('div', { class: `seg a${a.key % 4}`, style: `flex:${Math.max(p, 0.0001)} 1 0`, title: `${letter(a.key)}: P(best) ${pct(p, 1)}` },
        p >= 0.12 ? `${letter(a.key)} ${pct(p, 0)}` : '');
    }));
}

function geneTile(ctx, g, open) {
  const [locus, name] = g.name.split('.');
  const best = g.arms.reduce((b, a) => ((g.pbest.get(a.key) ?? -1) > (g.pbest.get(b?.key) ?? -1) ? a : b), null);
  const live = g.states.map((s, i) => s === 'live' && i).filter((i) => i !== false);
  const preserved = g.states.map((s, i) => s === 'preserved' && i).filter((i) => i !== false);
  return h('button', { type: 'button', class: `card gene-tile ${g.status}`, onclick: open, 'aria-label': `Gene ${g.name}, ${g.status}` },
    h('div', { class: 'row' }, h('span', { class: 'locus' }, locus), h('h3', {}, name), h('span', { class: 'spacer' }), statusBadge(g.status)),
    g.description && h('p', { class: 'muted small desc' }, g.description),
    h('div', { class: 'small muted' }, 'P(best)'),
    pbestBar(g),
    h('ul', { class: 'allele-list' }, g.labels.map((label, i) =>
      h('li', { class: g.states[i] },
        alleleChip(i),
        h('span', { class: 'label' }, label || h('em', { class: 'muted' }, 'no label')),
        h('span', { class: 'num' }, g.pbest.get(i) == null ? '' : pct(g.pbest.get(i), 0)),
        h('span', { class: `state ${g.states[i]}`, title: ALLELE_STATE[g.states[i]][1] }, ALLELE_STATE[g.states[i]][0])))),
    g.status === 'suspended' && preserved.length > 0 &&
      h('p', { class: 'keep' }, '⏸ ', h('strong', {}, `Only ${live.map(letter).join(', ') || 'no allele'} has traffic. `),
        `${preserved.map(letter).join(', ')} ${preserved.length > 1 ? 'are' : 'is'} preserved in species without traffic; the test resumes when ${preserved.length > 1 ? 'one of them gets' : 'it gets'} traffic again.`),
    g.status === 'finished' && best && h('p', { class: 'won' }, '🏁 ', h('strong', {}, `${letter(best.key)} wins`), ` with P(best) ${pct(g.pbest.get(best.key), 0)}.`),
    h('div', { class: 'small muted foot' }, `${int(g.views)} views · ${int(g.arms.reduce((a, x) => a + x.conversions, 0))} conversions`));
}

// ---------- gene modal ----------

const DIMS = ['device', 'country', 'source', 'lang', 'path', 'utm'];

export function openGene(ctx, geneName, { openSpecies }) {
  const g = ctx.gene(geneName);
  if (!g) return;
  modal(g.name, geneDetails(ctx, g, { openSpecies }));
}

function geneDetails(ctx, g, { openSpecies }) {
  setChartWidth(window.innerWidth < 600 ? 380 : 560);
  const labels = { [g.name]: g.labels };
  const ids = g.labels.map((_, i) => String(i)).filter((i) => ctx.stats.allele_series?.[g.name]?.[i]);
  const color = (id) => Number(id) % 4;
  const name = (id) => `${letter(Number(id))} · ${g.labels[id] || ''}`;
  const series = ctx.stats.allele_series?.[g.name] ?? {};
  const legend = h('div', { class: 'legend' }, ids.map((id) => h('span', {}, h('span', { class: `dot a${color(id)}` }), name(id))));
  const rows = (ctx.stats.leaderboard ?? []).filter((r) => r.gene === g.name);
  const dimBox = h('div', {}, h('p', { class: 'muted small' }, 'Pick a dimension.'));
  const dimCtl = h('div', { class: 'seg-ctl', role: 'group', 'aria-label': 'Dimension' },
    DIMS.map((d) => h('button', { type: 'button', class: 'ghost', onclick: (e) => {
      for (const b of dimCtl.children) b.className = b === e.currentTarget ? 'on' : 'ghost';
      breakdown(ctx, g, d, dimBox);
    } }, d)));
  queueMicrotask(() => dimCtl.firstChild.click());

  return [
    h('div', { class: 'row' }, statusBadge(g.status), h('span', { class: 'muted' }, g.description || '')),
    h('div', { class: 'card flat' }, h('h3', {}, 'P(best)'),
      h('p', { class: 'muted small' }, `The chance that each allele converts best on ${ctx.goal}, from Beta posteriors of views and conversions. Sums to 100%.`),
      pbestBar(g, { big: true })),
    h('div', { class: 'card flat' }, h('h3', {}, 'Leaderboard'),
      h('p', { class: 'muted small' }, '“Shown” counts page views where the gene’s block was on screen.'),
      leaderboardTable(h, rows, labels, alleleChip)),
    h('div', { class: 'cols2' },
      h('div', { class: 'card flat' }, h('h3', {}, 'Conversion over time'), h('p', { class: 'muted small' }, 'Cumulative: conversions so far / views so far.'),
        legend.cloneNode(true), ids.length ? lineChart(h, ctx.days, cumulative(series, ctx.days, ctx.goal), ids, color, name) : h('p', { class: 'muted' }, 'No data yet.')),
      h('div', { class: 'card flat' }, h('h3', {}, 'Views per day'), h('p', { class: 'muted small' }, 'How the traffic was split between the alleles.'),
        legend, ids.length ? barChart(h, ctx.days, series, ids, color, name) : h('p', { class: 'muted' }, 'No data yet.'))),
    h('div', { class: 'card flat' }, h('div', { class: 'row' }, h('h3', {}, 'Breakdown'), h('span', { class: 'spacer' }), dimCtl), dimBox),
    h('div', { class: 'card flat' }, h('h3', {}, 'Carrier species'),
      h('p', { class: 'muted small' }, 'Species carry one allele of every gene. An allele lives as long as one live species carries it.'),
      h('div', { class: 'carriers-grid' }, g.labels.map((label, i) => {
        const carriers = ctx.live.filter((s) => (s.genotype[g.name] ?? 0) === i);
        return h('div', { class: 'carrier' },
          h('div', { class: 'row' }, alleleChip(i), h('strong', {}, label || '—'), h('span', { class: `state ${g.states[i]}` }, ALLELE_STATE[g.states[i]][0])),
          carriers.length
            ? h('div', { class: 'pills' }, carriers.map((s) => h('button', { type: 'button', class: `pill link${ctx.traffic.has(s.id) ? '' : ' idle'}`, onclick: () => openSpecies(s.id) },
                h('span', { class: `dot c${ctx.color(s.id)}` }), ctx.name(s.id))))
            : h('span', { class: 'warn' }, 'no carrier'));
      }))),
  ];
}

async function breakdown(ctx, g, dim, box) {
  box.replaceChildren(h('p', { class: 'muted small' }, 'Loading…'));
  try {
    const data = await dimStats(dim);
    const byAllele = data.alleles?.[g.name] ?? {};
    const values = new Map();
    for (const [allele, byValue] of Object.entries(byAllele))
      for (const [value, m] of Object.entries(byValue)) {
        const v = values.get(value) ?? values.set(value, { total: 0, alleles: {} }).get(value);
        v.total += m.view ?? 0;
        v.alleles[allele] = m;
      }
    const top = [...values].sort((a, b) => b[1].total - a[1].total).slice(0, 10);
    if (!top.length) return box.replaceChildren(h('p', { class: 'muted' }, 'No data yet.'));
    const alleles = g.labels.map((_, i) => String(i)).filter((i) => byAllele[i]);
    box.replaceChildren(h('div', { class: 'scroll' }, h('table', { class: 'breakdown' },
      h('thead', {}, h('tr', {}, h('th', {}, dim), h('th', { class: 'num' }, 'Views'), alleles.map((a) => h('th', { class: 'num' }, alleleChip(Number(a)))))),
      h('tbody', {}, top.map(([value, v]) => {
        const rates = alleles.map((a) => (v.alleles[a]?.view ? (v.alleles[a][ctx.goal] ?? 0) / v.alleles[a].view : null));
        const best = Math.max(...rates.filter((r) => r != null));
        return h('tr', {}, h('td', {}, value), h('td', { class: 'num' }, int(v.total)),
          rates.map((r, i) => h('td', { class: `num${r != null && r === best && r > 0 ? ' top' : ''}` },
            r == null ? h('span', { class: 'muted' }, '–') : pct(r), h('div', { class: 'muted small' }, int(v.alleles[alleles[i]]?.view ?? 0)))));
      })))),
      h('p', { class: 'muted small' }, `Conversion on ${ctx.goal} per allele, with views below; top 10 ${dim} values. Small numbers are noisy.`));
  } catch (err) {
    box.replaceChildren(h('p', { class: 'error' }, err.message));
  }
}
