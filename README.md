# natsel-control

Control Plane of [natsel](https://github.com/vvapnik/natsel) (POC): the gene pool, species and populations
live in Cloudflare D1; every change of a traffic distribution is published to Workers KV, where the
Breeder reads it on the edge. The control panel (`public/`) is served by the same Worker as static assets;
people sign in with a login and password (an HttpOnly session cookie, 12 hours), scripts use a bearer token
(`Authorization: Bearer <API_TOKEN>`). Cloudflare Access can replace both later.

### The panel (demo edition, TASK-70.21)

Built to explain natsel, not for daily work. Tabs: **Gene Pool** (a gene is an A/B test: tiles with the alleles
A, C, G, T, a P(best) bar summing to 100% and a status: Pending, Active, Suspended, Finished), **Species** (tiles with
the nested genes, Wildtype highlighted, new species and approval), **Populations** (a map of how the population rules
overlap, a page per population with its rule and an editable traffic split) and **Environments** (read-only). Details
open in modals: a gene (leaderboard, conversion over time per allele, breakdowns, carrier species) or a species.

- P(best): the chance that an allele converts best on the goal, from Beta(1 + conversions, 1 + misses) posteriors
  by Monte Carlo (`public/model.js`); alleles without views are left out. One goal for now (`GOAL`, `click:github`).
- A gene is **Finished** at P(best) ≥ 95%, **Suspended** when at most one allele has traffic and the others are only
  preserved in species without traffic (nothing is lost; the test resumes when one gets traffic again), **Pending**
  without views, **Active** otherwise.
- Letters are display only: dna, KV and the API keep allele numbers 0…3; a gene has at most four alleles.

The Control Plane decides the distribution of traffic between species for each population;
the Breeder only executes it.

## Model

- **Gene** `<locus>.<name>` with 2+ alleles; allele 0 is the default. Gene names are never reused.
- **Species**: one allele of every live gene. A new gene enters every live species with allele 0.
- **Draft**: a new species is a draft until approved (`POST /api/species/:id/approve`); a draft cannot get a share.
- **Population**: species competing for one niche; its **distribution** gives each species a share (sums to 100%).
  Members are the species in the distribution; a member may have a share of 0, and leaving a species out removes it
  from this population only (no extinction). A population has a **rule** `{ device?: [mobile|tablet|desktop],
  country?: [ISO 3166 alpha-2] }` (AND between conditions, OR within a list) and a **priority** (lower first).
  Populations are exclusive: the Breeder takes the first matching one, `all` last.
- **`all`** (built in): everybody no other population takes. It has no rule, cannot be deleted and always contains
  Wildtype.
- **Wildtype** (built in, `species.base = 1`): every allele 0 (A). It cannot go extinct; new genes enter it with
  allele 0 like every species. Whenever the Breeder cannot decide a species (no snapshot, no secret, a bot, an error)
  the visitor sees the page as built, which is Wildtype, and statistics are written under Wildtype's id.
- **Invariant**: every allele is carried by at least one live species. A new gene's non-default alleles
  are reported as `orphans` by `GET /api/pool` until species carry them; a species cannot go extinct
  if it is the last carrier of an allele or still has traffic.

## API

| Method | Path | |
|---|---|---|
| POST | `/api/login` | `{ login, password }` → session cookie; `/api/logout` clears it |
| GET | `/api/me` | the signed-in user |
| GET | `/api/pool` | live genes, species count, orphan alleles |
| GET, POST | `/api/genes` | list; register `{ name, description?, alleles: [labels] }` |
| POST | `/api/genes/sync` | sync with the genes in the deployed code `{ genes: [{ name, alleles }], dry_run? }`: creates new genes, appends new alleles, marks genes missing from the code removed; conflicts (fewer alleles, a removed name back) are reported, not applied; an empty list is refused |
| DELETE | `/api/genes/:name` | remove a gene (fixed or extinct) |
| GET, POST | `/api/species` | list (`?all=1` with extinct); create `{ name?, parent_id?, alleles: { gene: allele } }` |
| POST | `/api/species/:id/approve` | approve a draft; only approved species can get traffic |
| POST | `/api/species/:id/extinct` | extinction |
| GET | `/api/species/:id/history` | species history |
| GET, POST | `/api/populations` | list in the order the Breeder tries them; create `{ id, name?, rule, priority? }` (priority 0…999999, default 100) |
| GET, PATCH, DELETE | `/api/populations/:id` | population with its distribution; PATCH `{ name?, rule?, priority? }` (`all`: name only); `all` cannot be deleted |
| PUT | `/api/populations/:id/distribution` | `{ "<species id>": percent }`, two decimals max, sum 100 |
| GET | `/api/populations/:id/snapshot` | what the Breeder sees |
| POST | `/api/publish` | republish every snapshot and the populations index (after a migration) |
| GET | `/api/stats` | statistics from the site Worker (`/natsel/stats`): `?population&from&to&dim&group&goal`; hourly aggregates, allele leaderboard, species totals, daily series; `population=*&dim=match` for the population map |
| GET | `/api/history` | all history events, newest first (`?limit`, max 1000) |

### KV snapshot (`population:<id>`)

```json
{ "population": "all", "version": 3, "published_at": "…",
  "species": [ { "id": "sp-33b978f5", "name": "Wildtype", "share_bp": 9000, "dna": "hero.cta=0;hero.headline=0" } ],
  "genes": { "hero.cta": ["Why your project needs it", "See why it works"] },
  "base": { "id": "sp-33b978f5", "name": "Wildtype", "dna": "hero.cta=0;hero.headline=0" } }
```

`share_bp` is in basis points (10000 = 100%); `dna` is the unsigned payload, the Breeder signs it.
Species with a zero share are left out. `name` and `genes` (allele labels) are display data for the site's
public /lab/ page; the Breeder ignores them. `base` names the species the Breeder's fallback is counted as.

### KV populations index (`populations`)

```json
[ { "id": "mobile", "priority": 100, "rule": { "device": ["mobile", "tablet"] } },
  { "id": "all", "priority": 1000000, "rule": {} } ]
```

In the order the Breeder tries them, `all` last. Rewritten on every population change and by `POST /api/publish`.

## Development

```bash
npm install
cp .dev.vars.example .dev.vars   # local login admin / local-dev-password
npm run migrate:local
npm run dev
npm test
```

Deploy: create the D1 database and KV namespace, put their ids into `wrangler.jsonc`, then

```bash
npx wrangler secret put PANEL_LOGIN
npx wrangler secret put PANEL_PASSWORD
npx wrangler secret put SESSION_SECRET   # e.g. the output of: openssl rand -base64 32
npx wrangler secret put API_TOKEN        # optional, for scripts
npx wrangler secret put STATS_TOKEN      # the same value as the site Worker's STATS_TOKEN (statistics in the panel)
npm run migrate:remote
npm run deploy
```

The panel's statistics read the site Worker `natsel` over the service binding `SITE`; locally set `STATS_URL`
to the site's `wrangler dev` (see `.dev.vars.example`).

Optional Cloudflare Access: set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` of the Access application; it then
replaces the password and the token. With nothing configured the Worker refuses every request.

natsel is developed with the help of Claude Code (Anthropic). License: MIT.
