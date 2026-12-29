import * as views from './views.mjs';

const $ = (selector) => document.querySelector(selector);
const show = (id, html) => { $(id).innerHTML = html; };

const LAST = views.STEPS.length - 1;
const STEP_MS = 2200;
const state = { step: LAST, timer: null, filter: { kind: 'all', query: '' }, open: null, part: 'decoded', proofPart: 'decoded' };

function showNetwork() {
  const network = location.hash === '#mainnet' ? 'mainnet' : 'esmeralda';
  for (const view of document.querySelectorAll('[data-view]')) view.hidden = view.dataset.view !== network;
  for (const button of document.querySelectorAll('[data-network]')) {
    button.setAttribute('aria-pressed', button.dataset.network === network);
  }
}

function showStep(data, step) {
  state.step = step;
  show('#walkthrough', views.walkthrough(data, step));
  show('#step-text', views.stepText(data, step));
  for (const button of document.querySelectorAll('[data-step]')) {
    if (Number(button.dataset.step) === step) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  }
}

function stop() {
  clearInterval(state.timer);
  state.timer = null;
  $('#play').textContent = 'Play';
}

function play(data) {
  if (state.timer) return stop();
  showStep(data, state.step === LAST ? 0 : state.step);
  $('#play').textContent = 'Pause';
  // On a phone the button is below the cards it moves.
  if ($('#walkthrough').getBoundingClientRect().top < 0) $('#walkthrough').scrollIntoView();
  state.timer = setInterval(() => {
    showStep(data, state.step + 1);
    if (state.step === LAST) stop();
  }, STEP_MS);
}

function showRefusals(data) {
  const shown = views.matchingRefusals(data, state.filter).length;
  show('#refusals', views.refusalRows(data, state.filter, state.open, state.part));
  $('#shown').textContent = `Showing ${shown} of ${data.refusals.length}`;
  for (const button of document.querySelectorAll('[data-kind]')) {
    button.setAttribute('aria-pressed', button.dataset.kind === state.filter.kind);
  }
}

function showCount(data) {
  const preview = $('#preview').checked;
  show('#count', views.countHeadline(data, preview));
  show('#totals', views.verdictTotals(data, preview));
  show('#count-rows', views.countRows(data, preview));
}

function tryCall(data) {
  const { key, invite, method, fee } = Object.fromEntries(new FormData($('#try')));
  show('#try-result', views.tryResult(data, { key, invite, method, fee: Number(fee) }));
}

async function copy(button) {
  const text = button.dataset.copy ?? button.closest('.inspector, .command').querySelector('pre').textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => { button.textContent = 'Copy'; }, 1500);
}

/** Runs `render` and puts the focus back on the button that replaced the one clicked. */
function keepFocus(render, selector) {
  render();
  $(selector)?.focus({ preventScroll: true });
}

function onClick(data, event) {
  const button = event.target.closest('button');
  if (!button) return;
  const { network, step, kind, open, part, id, show: refusal } = button.dataset;
  if (network) location.hash = network;
  else if (button.id === 'play') play(data);
  else if (step) { stop(); showStep(data, Number(step)); }
  else if (kind) { state.filter.kind = kind; showRefusals(data); }
  else if (open) {
    state.open = state.open === open ? null : open;
    keepFocus(() => showRefusals(data), `[data-open="${open}"]`);
  } else if (part && id === data.first_call.id) {
    state.proofPart = part;
    keepFocus(() => show('#proof-inspector', views.inspector(data, id, part)), `#proof-inspector [data-part="${part}"]`);
  } else if (part) {
    state.part = part;
    keepFocus(() => showRefusals(data), `#refusals [data-part="${part}"]`);
  } else if (refusal) {
    Object.assign(state, { filter: { kind: 'all', query: '' }, open: refusal });
    $('#query').value = '';
    showRefusals(data);
    const target = $(`[data-open="${refusal}"]`);
    target.focus({ preventScroll: true });
    target.closest('tr').scrollIntoView({ block: 'start' });
  } else if (button.matches('.copy')) copy(button);
}

async function start() {
  showNetwork();
  addEventListener('hashchange', () => { showNetwork(); scrollTo(0, 0); });
  const response = await fetch('data.json');
  if (!response.ok) throw new Error(`data.json: HTTP ${response.status}`);
  const data = await response.json();

  show('#steps', views.STEPS.map((s, i) => `<li><button type="button" data-step="${i}">${views.escape(s.name)}</button></li>`).join(''));
  show('#kinds', Object.entries(views.KINDS).map(([kind, name]) => `<button type="button" data-kind="${kind}">${name}</button>`).join(''));
  showStep(data, LAST);
  show('#proof', views.liveProof(data));
  show('#proof-inspector', views.inspector(data, data.first_call.id, state.proofPart));
  showRefusals(data);
  show('#vault-proof', views.vaultProof(data));
  $('#try [name=fee]').value = data.first_call.fee_offered;
  tryCall(data);
  showCount(data);
  show('#excluded', views.excludedRows(data));
  show('#addresses', views.esmeraldaAddresses(data));
  show('#mainnet', views.mainnet(data));

  document.addEventListener('click', (event) => onClick(data, event));
  $('#query').addEventListener('input', (event) => { state.filter.query = event.target.value; showRefusals(data); });
  $('#preview').addEventListener('change', () => showCount(data));
  $('#try').addEventListener('input', () => tryCall(data));
  $('#try').addEventListener('submit', (event) => event.preventDefault());
}

start().catch((error) => {
  console.error(error);
  $('#problem').hidden = false;
});
