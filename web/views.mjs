// Turns the evidence in data.json into HTML strings. No DOM and no network here, so the tests can read the output.

import { refusalOf } from './rules.mjs';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);

export const number = (n) => Number(n).toLocaleString('en-US');
/** Microtari as TARI, with all six decimals. */
export const tari = (micro) => (micro / 1e6).toFixed(6);
export const chips = (units) => number(units / 1e6);
const utc = (time) => `${time.slice(0, 19)} UTC`;

/** Keeps the start and end of a long id. The full value stays in the title and in the copy button. */
export function short(id) {
  const [prefix, hex] = id.includes('_') ? [id.slice(0, id.lastIndexOf('_') + 1), id.slice(id.lastIndexOf('_') + 1)] : ['', id];
  return hex.length > 16 ? `${prefix}${hex.slice(0, 8)}…${hex.slice(-6)}` : id;
}
const code = (id) => `<code title="${escape(id)}">${escape(short(id))}</code>`;
const copy = (value, what) =>
  `<button class="copy" type="button" data-copy="${escape(value)}" aria-label="Copy ${escape(what)}">Copy</button>`;
const link = (href, text) => `<a href="${escape(href)}" rel="noopener">${text}</a>`;
const source = (data, file) => link(`${data.repo}/blob/main/${file}`, `<code>${escape(file)}</code>`);

const row = (term, value) => `<div><dt>${term}</dt><dd>${value}</dd></div>`;
const address = (term, id) => row(term, `<code class="full">${escape(id)}</code> ${copy(id, term)}`);

/** What each party holds after each of the five steps. */
export const STEPS = [
  {
    name: 'New key',
    text: () => 'The user has a new key. It holds 0 TARI and has no account on the network.',
    shows: { invite: false, account: false, partner: false, paid: false },
  },
  {
    name: 'Signed invite',
    text: () => 'The operator signs a single-use invite for one partner and one method. This happens off chain and costs nothing.',
    shows: { invite: true, account: false, partner: false, paid: false },
  },
  {
    name: 'first_call',
    text: () => 'The user signs one transaction. Its fee intent creates their account and calls first_call, which checks the invite and the caps.',
    shows: { invite: true, account: true, partner: false, paid: false },
  },
  {
    name: 'Partner claim',
    text: () => 'Inside the same call, the sponsor calls claim() on the partner. The partner’s state changes and it returns 1,000 chips.',
    shows: { invite: true, account: true, partner: true, paid: false },
  },
  {
    name: 'Fee paid',
    text: (data) =>
      `The campaign vault pays the exact fee, ${tari(data.first_call.fee_paid)} TARI. The user has the chips and still holds 0 TARI.`,
    shows: { invite: true, account: true, partner: true, paid: true },
  },
];

export function walkthrough(data, index) {
  const { first_call: call, campaign } = data;
  const step = STEPS[index];
  const previous = STEPS[index - 1]?.shows ?? step.shows;
  const has = step.shows;
  const fact = (key, label, before, after) =>
    `<div class="fact${has[key] && !previous[key] ? ' changed' : ''}"><dt>${label}</dt><dd>${has[key] ? after : before}</dd></div>`;
  const flow = (key, there, back) =>
    `<div class="flow${has[key] ? ' on' : ''}" aria-hidden="true"><span class="there">${there}</span><span class="back">${back}</span></div>`;
  return `
    <div class="parties">
      <section class="party">
        <h3>New user</h3>
        <p class="who">key ${code(call.user)}</p>
        <dl>
          <div class="fact lead"><dt>TARI held</dt><dd>0${has.paid ? ' <span class="was">was 0</span>' : ''}</dd></div>
          ${fact('account', 'Account', 'none', 'created')}
          ${fact('paid', 'Chips', '0', chips(call.chips))}
        </dl>
      </section>
      ${flow('account', 'invite + signature', has.paid ? '1,000 chips' : '')}
      <section class="party">
        <h3>Campaign vault</h3>
        <p class="who">FirstCallSponsor, campaign ${campaign.campaign_id}</p>
        <dl>
          <div class="fact lead${has.paid && !previous.paid ? ' changed' : ''}"><dt>TARI in the vault</dt><dd>${tari(has.paid ? call.vault_after.balance : call.vault_before.balance)}${has.paid ? ` <span class="was">was ${tari(call.vault_before.balance)}</span>` : ''}</dd></div>
          ${fact('paid', 'Fee paid', '0', `${tari(call.fee_paid)} TARI`)}
          ${fact('invite', 'Invite', 'not signed', has.paid ? 'used' : has.account ? 'checked' : 'signed, unused')}
        </dl>
      </section>
      ${flow('partner', 'claim()', '1,000 chips')}
      <section class="party">
        <h3>Partner app</h3>
        <p class="who">OotlebookChips</p>
        <dl>
          ${fact('partner', 'State version', '0', `${call.partner_version} <span class="was">was 0</span>`).replace('class="fact', 'class="fact lead')}
          ${fact('partner', 'Method called', 'none', '<code>claim()</code>')}
          <div class="fact"><dt>Change to its code</dt><dd>none</dd></div>
        </dl>
      </section>
    </div>`;
}

export const stepText = (data, index) => `<strong>${index + 1} of ${STEPS.length}.</strong> ${escape(STEPS[index].text(data))}`;

const NAMES = (data) => ({
  [data.first_call.account]: 'the user’s new account',
  [data.first_call.chips_vault]: 'the user’s chips vault',
  [data.campaign.target_component]: 'the partner component',
  [data.campaign.sponsor]: 'the sponsor component',
  [data.campaign.fee_vault]: 'the campaign vault',
});

export function liveProof(data) {
  const call = data.first_call;
  const share = ((call.compute / call.compute_limit) * 100).toFixed(1);
  const names = NAMES(data);
  const kind = (id) =>
    names[id] ?? (id.startsWith('nft_') ? (id.includes('_u64_') ? 'burnt receipt for invite 1' : 'burnt receipt for the user’s key') : 'the chips resource');
  return `
    <div class="tx-head">
      <p><span class="tag good">Committed</span> <code class="full">${escape(call.id)}</code> ${copy(call.id, 'the transaction id')}</p>
      <p class="links">
        ${link(`${data.indexer}/transactions/${call.id}`, 'Transaction on the indexer')}
        ${link(`${data.indexer}/transaction-receipts/${call.id}`, 'Receipt on the indexer')}
      </p>
      <p class="note">The public indexer drops transaction bodies after about 50 epochs, so the first link will stop working. The copy below stays.</p>
    </div>
    <dl class="numbers">
      ${row('Fee, all from the campaign vault', `${number(call.fee_paid)} <small>microtari</small>`)}
      ${row('Compute used', `${number(call.compute)} <small>of ${number(call.compute_limit)} (${share}%)</small><span class="meter"><svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect width="${share}" height="4"/></svg></span>`)}
      ${row('Epoch', `${call.epoch} <small>${utc(call.created)}</small>`)}
    </dl>
    <div class="scroll" tabindex="0" role="region" aria-label="State before and after the call">
    <table class="stack">
      <thead><tr><th scope="col">State</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Saved answer</th></tr></thead>
      <tbody>
        <tr><th scope="row">Campaign vault</th><td data-label="Before">${number(call.vault_before.balance)} microtari</td><td data-label="After">${number(call.vault_after.balance)} microtari</td><td data-label="Saved answer">${source(data, 'evidence/state/sponsor-vault-after-first-call.json')}</td></tr>
        <tr><th scope="row">User’s account</th><td data-label="Before">not found (HTTP ${call.account_status_before})</td><td data-label="After">exists, holds one vault: ${chips(call.chips)} chips, no TARI</td><td data-label="Saved answer">${source(data, 'evidence/state/user-account-after.json')}</td></tr>
        <tr><th scope="row">Partner component</th><td data-label="Before">version ${call.partner_version - 1}</td><td data-label="After">version ${call.partner_version}, listed in <code>diff_summary.upped</code></td><td data-label="Saved answer">${source(data, 'evidence/esmeralda/first-call.json')}</td></tr>
      </tbody>
    </table></div>
    <details class="upped"><summary>All ${call.upped.length} substates this transaction wrote</summary>
      <ul>${call.upped.map((s) => `<li>${code(s.id)} <span>version ${s.version}, ${escape(kind(s.id))}</span></li>`).join('')}</ul>
    </details>`;
}

const RAW = {
  decoded: { name: 'Decoded receipt', of: (r) => r.decoded },
  transaction: { name: 'Transaction', of: (r) => r.transaction },
  receipt: { name: 'Receipt as served', of: (r) => r.receipt },
};

/** The saved indexer answers for one transaction, as text. */
export function inspector(data, id, part) {
  const record = data.records[id];
  const parts = Object.keys(RAW).filter((key) => RAW[key].of(record));
  const shown = parts.includes(part) ? part : parts[0];
  const value = RAW[shown].of(record);
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return `
    <div class="inspector">
      <div class="bar">
        <div class="choices" role="group" aria-label="Part of the record">${parts
          .map((key) => `<button type="button" data-part="${key}" data-id="${id}" aria-pressed="${key === shown}">${RAW[key].name}</button>`)
          .join('')}</div>
        <button class="copy" type="button" data-copy-pre>Copy</button>
      </div>
      <pre tabindex="0" aria-label="${RAW[shown].name}">${escape(text)}</pre>
      <p class="note">${record.receipt ? '' : 'The network makes no receipt for an aborted transaction. '}From ${source(data, record.file)}</p>
    </div>`;
}

export const KINDS = { all: 'All', invite: 'Invites', rules: 'Call rules', refund: 'Refunds' };

export function matchingRefusals(data, { kind, query }) {
  const words = query.trim().toLowerCase();
  return data.refusals.filter(
    (r) => (kind === 'all' || r.kind === kind) && [r.attempt, r.detail, r.reason, r.id].some((s) => s.toLowerCase().includes(words)),
  );
}

export function refusalRows(data, filter, open, part) {
  const shown = matchingRefusals(data, filter);
  if (!shown.length) return '<tr class="empty"><td colspan="4">No refusal matches. Clear the search or choose All.</td></tr>';
  return shown
    .map((r) => {
      const isOpen = open === r.id;
      const reason = r.reason.replace(/(component|uuid)_([0-9a-f]{64})/g, (id) => short(id));
      return `
      <tr${isOpen ? ' class="open"' : ''}>
        <th scope="row">${escape(r.attempt)}</th>
        <td data-label="Reason given"><span class="reason">${escape(reason)}</span></td>
        <td data-label="Transaction" class="hash"><code title="${r.id}">${short(r.id)}</code> ${copy(r.id, 'the transaction id')}</td>
        <td class="act"><button type="button" class="more" data-open="${r.id}" aria-expanded="${isOpen}">${isOpen ? 'Close' : 'Inspect'}<span class="sr"> ${escape(r.attempt)}</span></button></td>
      </tr>${isOpen ? `<tr class="detail"><td colspan="4">${refusalDetail(data, r, part)}</td></tr>` : ''}`;
    })
    .join('');
}

function refusalDetail(data, r, part) {
  const aborted = r.outcome === 'Abort';
  return `
    <p>${escape(r.detail)}</p>
    <dl class="pairs">
      ${row('Transaction', `<code class="full">${r.id}</code>`)}
      ${row('Sent', utc(r.created))}
      ${row('Full reason', `<span class="reason">${escape(r.raw_reason)}</span> (${source(data, r.reason_from)})`)}
      ${row('Campaign vault', aborted ? 'Not touched. The network aborted the transaction, so it wrote nothing.' : `Not touched. The sender’s own account paid ${number(r.own_fee)} microtari, and the vault is not in the receipt’s list of changes.`)}
      ${row('On the indexer', link(`${data.indexer}/transactions/${r.id}`, 'Transaction') + (aborted ? '' : ` ${link(`${data.indexer}/transaction-receipts/${r.id}`, 'Receipt')}`))}
    </dl>
    ${inspector(data, r.id, part)}`;
}

export function vaultProof(data) {
  const { before, after, next } = data.vault_proof;
  return `
    <dl class="numbers">
      ${row('Vault before the nine attempts', `${number(before.balance)} <small>microtari, version ${before.version}</small>`)}
      ${row('Vault after them', `${number(after.balance)} <small>microtari, version ${after.version}</small>`)}
    </dl>
    <p class="note">Every write to a vault raises its version by one. Version ${next.version} came later, at ${next.created.slice(11, 19)} UTC, from transaction ${code(next.id)}, a sponsored call that did commit.
    Read it yourself: ${source(data, 'evidence/state/sponsor-vault-after-refusals.json')}</p>`;
}

/** The live transaction that was refused for `reason`. */
const liveExample = (data, reason) => data.refusals.find((r) => r.reason.startsWith(reason));

export function tryResult(data, call) {
  const reason = refusalOf(call, data.campaign);
  if (!reason && call.fee < data.first_call.fee_paid) {
    return `<p class="verdict bad">The offer is too low.</p>
      <p>It passes the sponsor’s own rules, but the live call cost ${number(data.first_call.fee_paid)} microtari, and the network rejects a transaction that does not cover its fee.</p>`;
  }
  if (!reason) {
    return `<p class="verdict good">The sponsor runs this call.</p>
      <p>It calls <code>claim()</code> and pays the fee the network charges, up to the ${number(call.fee)} microtari offered. The live call offered ${number(data.first_call.fee_offered)} and paid ${number(data.first_call.fee_paid)}.</p>`;
  }
  const example = liveExample(data, reason);
  return `<p class="verdict bad">Refused: <span class="reason">${escape(reason)}</span></p>
    <p>Nothing is paid, and the invite stays as it was. The same thing happened live: <button type="button" class="textlink" data-show="${example.id}">${escape(example.attempt.toLowerCase())}, ${short(example.id)}</button></p>`;
}

const VERDICTS = {
  counted: ['Counted', 'Would count as a sponsored first call'],
  excluded_account: ['Our own key', 'A valid first call, but we hold the key'],
  extra_main_instructions: ['Extra instructions', 'The user appended something to the main intent'],
  no_registered_campaign: ['Not a first call', 'No registered campaign took part'],
  not_committed: ['Did not commit', 'The network refused it'],
};

export function countHeadline(data, preview) {
  return `
    <div class="count"><p class="big">${data.bench.counted}</p><p>confirmed external users</p></div>
    ${preview ? `<div class="count preview"><p class="tag warn">Internal preview, not external users</p><p class="big">${data.preview.counted}</p><p>first calls would count if we did not exclude our own keys. We hold the keys of these users.</p></div>` : ''}`;
}

export function countRows(data, preview) {
  const { transactions } = preview ? data.preview : data.bench;
  const files = Object.fromEntries(data.bench.transactions.map((t) => [t.id, t.file]));
  return transactions
    .map((t) => {
      const [name, meaning] = VERDICTS[t.verdict];
      const changed = preview && t.verdict === 'counted';
      return `<tr${changed ? ' class="preview"' : ''}>
        <th scope="row">${escape(files[t.id].replace('.json', '').replaceAll('-', ' '))}</th>
        <td data-label="Transaction">${code(t.id)}</td>
        <td data-label="Verdict"><code>${t.verdict}</code></td>
        <td data-label="Meaning">${changed ? `${name} in this preview only. ${escape(meaning)}.` : `${escape(meaning)}.`}</td>
      </tr>`;
    })
    .join('');
}

export function verdictTotals(data, preview) {
  const { verdicts } = preview ? data.preview : data.bench;
  return Object.entries(verdicts).map(([verdict, n]) => `<li><strong>${n}</strong> <code>${verdict}</code></li>`).join('');
}

export const excludedRows = (data) =>
  data.excluded
    .map((e) => `<tr><th scope="row" class="hash">${code(e.key)} ${copy(e.key, 'the key')}</th><td data-label="Role">${escape(e.role)}</td><td data-label="Network">${escape(e.network)}</td></tr>`)
    .join('');

export function esmeraldaAddresses(data) {
  const { campaign } = data;
  return `<dl class="pairs">
    ${address('Sponsor component', campaign.sponsor)}
    ${address('Sponsor template', campaign.sponsor_template)}
    ${address('Campaign vault', campaign.fee_vault)}
    ${address('Partner component', campaign.target_component)}
    ${row('Indexer', link(data.indexer, escape(data.indexer)))}
    ${row('Limits', `${number(campaign.max_fee_per_call)} microtari a call, ${number(campaign.epoch_cap)} an epoch, ${number(campaign.total_cap)} in total. Expires after epoch ${campaign.expiry_epoch}.`)}
  </dl>`;
}

export function mainnet(data) {
  const { mainnet: net } = data;
  const none = '<span class="none">Not deployed yet</span>';
  const check = (ok, text, from) => `<tr><th scope="row">${text}</th><td data-label="Result"><span class="tag ${ok ? 'good' : 'bad'}">${ok ? 'Yes' : 'No'}</span></td><td data-label="Read from">${from}</td></tr>`;
  const template = source(data, 'evidence/mainnet/ootlebook-chips-template.json');
  const component = source(data, 'evidence/mainnet/ootlebook-chips-component.json');
  return `
    <h2>FirstCall Sponsor</h2>
    <dl class="pairs">
      ${row('Sponsor template', none)}
      ${row('Sponsor component', none)}
      ${row('Campaign vault', none)}
      ${row('Transactions', '0')}
      ${row('Mainnet TARI (F1)', 'Pending. We hold none yet, and a campaign has to be funded with it.')}
      ${row('Partner confirmation (F2)', 'Pending. No partner has confirmed yet.')}
      ${row('Indexer', link(net.indexer, escape(net.indexer)))}
    </dl>
    <h2>First partner we want to ask: Ootlebook</h2>
    <p>OotlebookChips already runs on mainnet. We read its interface from the public indexer, and it fits FirstCall Sponsor without a change.</p>
    <dl class="pairs">
      ${address('Component', net.component)}
      ${address('Template', net.template)}
      ${row('Method', '<code>claim(&amp;mut self) -&gt; Bucket</code>')}
      ${row('Its own limit', `${chips(net.chips_per_claim)} chips a claim, ${net.claims_per_epoch} claims an epoch`)}
    </dl>
    <div class="scroll" tabindex="0" role="region" aria-label="Interface checks">
    <table class="stack">
      <thead><tr><th scope="col">What FirstCall Sponsor needs</th><th scope="col">Result</th><th scope="col">Read from</th></tr></thead>
      <tbody>
        ${check(net.checks.takes_no_arguments, 'claim takes no arguments', template)}
        ${check(net.checks.returns_one_bucket, 'claim returns one bucket', template)}
        ${check(net.checks.can_change_state, 'claim can change the component’s state', template)}
        ${check(net.checks.open_to_all, 'Anyone may call it', component)}
      </tbody>
    </table></div>
    <p class="note">This checks the interface only. We have not called this component, and its operator has not agreed to anything. The Esmeralda proof used our own copy of the same source.</p>`;
}
