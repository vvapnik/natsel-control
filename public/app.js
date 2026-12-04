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
          h('div', {}, h('dt', {}, 'Source'), h('dd', {}, h('a', { href: 'https://github.com/vvapnik/natsel', target: '_blank', rel: 'noopener' }, 'github.com/vvapnik/natsel')))))),
  ];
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
