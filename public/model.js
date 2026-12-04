// Demo panel model (TASK-70.21): pure functions, no DOM, so they run under `node --test`.
// Allele letters, P(best), gene and allele statuses, the population map layout.

/** Alleles are shown as letters; in dna, KV and the API they stay numbers 0…3. */
export const LETTERS = ['A', 'C', 'G', 'T'];
export const letter = (i) => LETTERS[i] ?? String(i);

/** P(best) at or above this ends a test: the gene is Finished. */
export const FINISHED_AT = 0.95;

// ---------- P(best) ----------

/** Small seeded PRNG (mulberry32), so P(best) does not flicker between renders. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** Gamma(shape >= 1) by Marsaglia–Tsang. */
function gamma(shape, rand) {
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x;
    let v;
    do {
      x = normal(rand);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rand();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

const beta = (a, b, rand) => {
  const x = gamma(a, rand);
  return x / (x + gamma(b, rand));
};

/**
 * P(best): the chance that each arm has the highest conversion rate, from Beta(1 + conversions, 1 + misses)
 * posteriors by Monte Carlo. Arms without views get null (no evidence; a flat prior would look like a winner);
 * with fewer than two arms with views there is nothing to compare and every arm gets null.
 * `arms` = [{ key, views, conversions }]. Returns Map key -> probability; the probabilities of arms with data sum to 1.
 */
export function pBest(arms, { draws = 20000, seed = 7 } = {}) {
  const out = new Map(arms.map((a) => [a.key, null]));
  const live = arms.filter((a) => a.views > 0);
  if (live.length < 2) return out;
  const rand = rng(seed);
  const wins = new Array(live.length).fill(0);
  for (let i = 0; i < draws; i++) {
    let best = -1;
    let bestValue = -1;
    live.forEach((a, k) => {
      const v = beta(1 + a.conversions, 1 + Math.max(0, a.views - a.conversions), rand);
      if (v > bestValue) [best, bestValue] = [k, v];
    });
    wins[best] += 1;
  }
  live.forEach((a, k) => out.set(a.key, wins[k] / draws));
  return out;
}

// ---------- genes ----------

/**
 * State of each allele of a gene: `live` (a species carrying it has traffic somewhere), `preserved` (only species
 * without traffic carry it: kept in the pool, it can come back), `lost` (no live carrier).
 * `species` = [{ id, genotype, extinct_at }], `traffic` = Set of species ids with a share > 0 in some population.
 */
export function alleleStates(gene, species, traffic) {
  return gene.labels.map((_, idx) => {
    const carriers = species.filter((s) => !s.extinct_at && (s.genotype[gene.name] ?? 0) === idx);
    if (carriers.some((s) => traffic.has(s.id))) return 'live';
    return carriers.length ? 'preserved' : 'lost';
  });
}

/**
 * Gene status, first match wins:
 * - finished: one allele has P(best) >= 95%;
 * - suspended: at most one allele has traffic, the others are preserved: the test waits, nothing is lost;
 * - pending: no views yet;
 * - active: the alleles compete.
 */
export function geneStatus({ states, pbest, views }) {
  const best = Math.max(0, ...[...pbest.values()].filter((p) => p != null));
  const withData = [...pbest.values()].filter((p) => p != null).length;
  if (withData >= 2 && best >= FINISHED_AT) return 'finished';
  if (states.filter((s) => s === 'live').length <= 1 && states.length > 1) return 'suspended';
  if (!views) return 'pending';
  return 'active';
}

/** Allele arms of one gene from the stats export (`alleles[gene][allele][metric]`). */
export function geneArms(gene, alleles, goal) {
  return gene.labels.map((_, idx) => {
    const m = alleles?.[gene.name]?.[idx] ?? {};
    return { key: idx, views: m.view ?? 0, conversions: m[goal] ?? 0, shown: m.shown ?? 0 };
  });
}

// ---------- population map ----------

/** Area of the intersection of two circles with radii r1, r2 at distance d. */
export function overlapArea(r1, r2, d) {
  if (d >= r1 + r2) return 0;
  if (d <= Math.abs(r1 - r2)) return Math.PI * Math.min(r1, r2) ** 2;
  const a = r1 * r1 * Math.acos((d * d + r1 * r1 - r2 * r2) / (2 * d * r1));
  const b = r2 * r2 * Math.acos((d * d + r2 * r2 - r1 * r1) / (2 * d * r2));
  const c = 0.5 * Math.sqrt((-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2));
  return a + b - c;
}

/** Distance at which two circles overlap by `area` (bisection). */
export function distanceFor(r1, r2, area) {
  if (area <= 0) return r1 + r2 + Math.min(r1, r2) * 0.15; // a visible gap: no overlap at all
  if (area >= Math.PI * Math.min(r1, r2) ** 2) return Math.abs(r1 - r2);
  let lo = Math.abs(r1 - r2);
  let hi = r1 + r2;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (overlapArea(r1, r2, mid) > area) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Euler layout of up to three populations inside the `all` canvas (width w, height h): circle area ~ the share of
 * traffic whose visitors match the population's rule, pairwise overlaps ~ visitors matching both rules.
 * `sets` = [{ id, size }], `pair(a, b)` = size of the overlap, `total` = all traffic. Returns [{ id, x, y, r }],
 * or null for more than three sets (the panel then shows only the intersection bars).
 */
export function eulerLayout(sets, pair, total, w, h) {
  if (sets.length === 0 || sets.length > 3 || !(total > 0)) return sets.length > 3 ? null : [];
  // Scale: the whole canvas is all traffic, but keep circles readable when a population is tiny.
  const k = (w * h * 0.9) / total;
  const radius = (size) => Math.max(Math.sqrt((size * k) / Math.PI), Math.min(w, h) * 0.06);
  const c = sets.map((s) => ({ id: s.id, r: radius(s.size), x: 0, y: 0 }));
  const area = (a, b) => pair(sets[a].id, sets[b].id) * k;
  if (c.length >= 2) c[1].x = distanceFor(c[0].r, c[1].r, area(0, 1));
  if (c.length === 3) {
    const d01 = c[1].x;
    const d02 = distanceFor(c[0].r, c[2].r, area(0, 2));
    const d12 = distanceFor(c[1].r, c[2].r, area(1, 2));
    // Trilateration; when the three distances cannot form a triangle, the nearest valid point.
    const x = d01 > 0 ? (d02 * d02 - d12 * d12 + d01 * d01) / (2 * d01) : 0;
    c[2].x = x;
    c[2].y = -Math.sqrt(Math.max(0, d02 * d02 - x * x));
  }
  // Fit into the canvas with a margin, centred.
  const minX = Math.min(...c.map((p) => p.x - p.r));
  const maxX = Math.max(...c.map((p) => p.x + p.r));
  const minY = Math.min(...c.map((p) => p.y - p.r));
  const maxY = Math.max(...c.map((p) => p.y + p.r));
  const fit = Math.min(1, (w * 0.92) / (maxX - minX), (h * 0.86) / (maxY - minY));
  const ox = w / 2 - ((minX + maxX) / 2) * fit;
  const oy = h / 2 - ((minY + maxY) / 2) * fit;
  return c.map((p) => ({ id: p.id, x: ox + p.x * fit, y: oy + p.y * fit, r: p.r * fit }));
}

/**
 * Intersections from the `match` dimension (`"de+mobile"` -> views): every combination with its size and the
 * population that gets those visitors (the first by priority). `order` = population ids in priority order.
 */
export function intersections(matchCounts, order) {
  const rank = new Map(order.map((id, i) => [id, i]));
  return Object.entries(matchCounts)
    .map(([key, views]) => {
      const ids = key === 'none' ? [] : key.split('+');
      const owner = ids.length ? [...ids].sort((a, b) => (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9))[0] : 'all';
      return { key, ids, views, owner };
    })
    .sort((a, b) => b.views - a.views);
}

/** Size of each population's rule and of each pair of rules, from intersections(). */
export function ruleSizes(list) {
  const sizes = new Map();
  const pairs = new Map();
  for (const { ids, views } of list) {
    for (const id of ids) sizes.set(id, (sizes.get(id) ?? 0) + views);
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const key = [ids[i], ids[j]].sort().join('+');
        pairs.set(key, (pairs.get(key) ?? 0) + views);
      }
  }
  return { sizes, pair: (a, b) => pairs.get([a, b].sort().join('+')) ?? 0 };
}
