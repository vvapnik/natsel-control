// natsel control panel, demo edition (TASK-70.21). Sign-in: POST /api/login sets an HttpOnly session cookie.
// Screens (hash routes): #pool, #species, #populations, #populations/<id>, #environments. Details open in a modal.

import { openGene as openGeneModal, poolView } from './pool.js';
import { openSpeciesModal, speciesView } from './species.js';
import { populationPage, populationsView } from './populations.js';
import { $, api, h, loadContext, setUnauthorized } from './ui.js';

let ctx = null;

const actions = {
  openGene: (name) => ctx && openGeneModal(ctx, name, actions),
  openSpecies: (id) => ctx && openSpeciesModal(ctx, id, actions),
  refresh: () => render(),
};

function environmentsView() {
  const site = 'https://natsel.vapnik.de';
  return [
    h('div', { class: 'head' }, h('h2', {}, 'Environments'),
      h('p', { class: 'muted' }, 'Where natsel runs. Read-only: an environment is set up in its repository, not here.')),
    h('div', { class: 'grid' },
      h('div', { class: 'card env' },
        h('div', { class: 'row' }, h('h3', {}, 'natsel'), h('span', { class: 'spacer' }), h('span', { class: 'status active' }, 'Live')),
        h('p', { class: 'muted' }, 'The natsel project site: documentation, the pitch and the live lab, evolving on its own traffic.'),
        h('dl', { class: 'facts wide' },
          h('div', {}, h('dt', {}, 'Domain'), h('dd', {}, h('a', { href: site, target: '_blank', rel: 'noopener' }, 'natsel.vapnik.de'))),
          h('div', {}, h('dt', {}, 'Lab'), h('dd', {}, h('a', { href: `${site}/lab/`, target: '_blank', rel: 'noopener' }, '/lab/ · public live numbers'))),
          h('div', {}, h('dt', {}, 'Breeder'), h('dd', {}, 'Cloudflare Worker natsel: picks a species per visitor and rewrites the page')),
          h('div', {}, h('dt', {}, 'Genes'), h('dd', {}, 'registered by the deploy pipeline from the site’s code')),
          h('div', {}, h('dt', {}, 'Source'), h('dd', {}, h('a', { href: 'https://github.com/vvapnik/natsel', target: '_blank', rel: 'noopener' }, 'github.com/vvapnik/natsel'))))),
      pbestCard()),
  ];
}

/** How P(best) and the gene statuses are computed (public/model.js), for the demo. */
function pbestCard() {
  const v = (base, sub) => [base, h('sub', {}, sub)];
  return h('div', { class: 'card env formula-card' },
    h('h3', {}, 'How P(best) is computed'),
    h('p', { class: 'muted' }, 'For every allele ', h('i', {}, 'i'), ' of a gene, over the last 30 days and all populations: ',
      h('i', {}, v('n', 'i')), ' page views of species carrying it, ', h('i', {}, v('c', 'i')), ' of them converted (the goal, ', h('code', {}, 'click:github'), ').'),
    h('div', { class: 'formula' }, h('i', {}, 'θ'), h('sub', {}, 'i'), ' ~ Beta(1 + ', h('i', {}, v('c', 'i')), ', 1 + ', h('i', {}, v('n', 'i')), ' − ', h('i', {}, v('c', 'i')), ')'),
    h('p', { class: 'muted small' }, 'The conversion rate of the allele, as a distribution: a flat prior updated by its views and conversions.'),
    h('div', { class: 'formula' }, 'P(best', h('sub', {}, h('i', {}, 'i')), ') = P(', h('i', {}, 'θ'), h('sub', {}, 'i'), ' > ', h('i', {}, 'θ'), h('sub', {}, 'j'), ' for every ', h('i', {}, 'j'), ' ≠ ', h('i', {}, 'i'), ')'),
    h('p', { class: 'muted small' }, 'Estimated by Monte Carlo: 20,000 draws of every θ, P(best) is the share of draws an allele wins. The values of a gene add up to 100%. The seed is fixed, so the numbers do not jump between page loads.'),
    h('ul', { class: 'plain small' },
      h('li', {}, 'Alleles without views are left out: with no evidence the flat prior would look like a winner.'),
      h('li', {}, 'With fewer than two alleles with views there is nothing to compare: no P(best).'),
      h('li', {}, h('strong', {}, 'Finished'), ': one allele reaches P(best) ≥ 95%. ', h('strong', {}, 'Suspended'), ': at most one allele has traffic, the others are preserved in species without traffic. ',
        h('strong', {}, 'Pending'), ': no views yet. ', h('strong', {}, 'Active'), ': otherwise.'),
      h('li', {}, 'Species get the same P(best) over their own views and conversions.')),
    h('p', { class: 'muted small' }, 'One goal for now; weights over several goals come later.'));
}

async function render() {
  const [key, sub, arg] = location.hash.slice(1).split('/');
  const route = ['pool', 'species', 'populations', 'environments'].includes(key) ? key : 'pool';
  for (const a of document.querySelectorAll('nav a')) a.classList.toggle('active', a.getAttribute('href') === `#${route}`);
  try {
    if (route !== 'environments') ctx = await loadContext();
    let nodes;
    if (route === 'pool') nodes = poolView(ctx, actions);
    else if (route === 'species') nodes = speciesView(ctx, actions);
    else if (route === 'populations') nodes = sub ? await populationPage(ctx, decodeURIComponent(sub), actions) : await populationsView(ctx, actions);
    else nodes = environmentsView();
    $('view').replaceChildren(...[nodes].flat(Infinity).filter(Boolean));
    // Deep links: #pool/gene/<name>, #species/<id> open the modal over the screen.
    if (route === 'pool' && sub === 'gene' && arg) actions.openGene(decodeURIComponent(arg));
    if (route === 'species' && sub && sub !== 'extinct') actions.openSpecies(decodeURIComponent(sub));
  } catch (err) {
    if (err.status !== 401) $('view').replaceChildren(h('p', { class: 'error' }, err.message));
  }
}

function show(user) {
  $('login').hidden = Boolean(user);
  $('app').hidden = !user;
  $('who').textContent = user ?? '';
  if (user) render();
}
setUnauthorized(() => show(null));

window.addEventListener('hashchange', () => !$('app').hidden && render());

// The modal closes when the backdrop is clicked (a click on the dialog element itself, outside its content).
$('modal').addEventListener('click', (e) => e.target === e.currentTarget && e.currentTarget.close());

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  $('login-error').textContent = '';
  try {
    const { login } = await api('login', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    form.reset();
    show(login);
  } catch (err) {
    $('login-error').textContent = err.status === 401 ? 'Wrong login or password.' : err.message;
  } finally {
    button.disabled = false;
  }
});

// Enter in the login field moves to the password instead of stopping on the empty-field warning.
$('login-form').login.addEventListener('keydown', (e) => {
  const pw = $('login-form').password;
  if (e.key === 'Enter' && !pw.value) {
    e.preventDefault();
    pw.focus();
  }
});

$('logout').addEventListener('click', async () => {
  await api('logout', { method: 'POST' }).catch(() => {});
  show(null);
});

api('me').then(({ login }) => show(login), () => show(null));
