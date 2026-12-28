// The base case is a real sponsored first call saved from Esmeralda. The refusals that also ran live are tested on
// their own saved records; the rest change one thing in the real record.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { count, excludedKeys, judge } from '../count.mjs';
import { decodeReceipt } from '../receipt.mjs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const live = (name) => JSON.parse(read(`evidence/esmeralda/${name}.json`));
const campaigns = JSON.parse(read('bench/campaigns.json'));
const [campaign] = campaigns;

const FIRST = 'first-call';
const nobody = new Set();
const verdict = (record) => judge(record, campaigns).verdict;
const body = (record) => Object.values(record.transaction.transaction.transaction)[0].body;
/** The real first call with one change. */
const changed = (change) => {
  const record = live(FIRST);
  change(record);
  return record;
};
/** Zeroes the first mention of an address in the receipt. The diff comes before the events. */
const removeFromDiff = (record, address) => {
  const bytes = Buffer.from(record.receipt, 'base64');
  const at = bytes.indexOf(Buffer.from(address.split('_')[1], 'hex'));
  assert.ok(at > 0);
  bytes.fill(0, at, at + 32);
  record.receipt = bytes.toString('base64');
};

test('a live sponsored first call counts, with the partner in diff_summary.upped', () => {
  const record = live(FIRST);
  const { counted, transactions: [t] } = count([record], campaigns, nobody);
  assert.equal(counted, 1);
  assert.equal(t.verdict, 'counted');
  assert.equal(t.partner, campaign.target_component);
  assert.ok(decodeReceipt(record.receipt).upped.some((s) => s.id === campaign.target_component));
  assert.ok(t.fee_paid > 0);
});

test('plain transfers and self-transfers do not count', () => {
  assert.equal(verdict(live('transfer')), 'no_registered_campaign');
  assert.equal(verdict(live('self-transfer')), 'no_registered_campaign');
});

test('a direct partner call that its user paid for does not count', () => {
  assert.equal(verdict(live('direct-claim')), 'no_registered_campaign');
});

test('a first call with an instruction appended to the main intent does not count', () => {
  assert.equal(verdict(live('appended')), 'extra_main_instructions');
});

test('extra, missing or changed fee instructions do not count', () => {
  const extra = changed((r) => body(r).transaction.fee_instructions.push({ DropAllProofsInWorkspace: null }));
  const missing = changed((r) => body(r).transaction.fee_instructions.pop());
  const elsewhere = changed((r) => {
    body(r).transaction.fee_instructions[4].CallMethod.call = { Address: campaign.target_component };
  });
  for (const record of [extra, missing, elsewhere]) assert.equal(verdict(record), 'unexpected_fee_instructions');
});

test('a call that leaves the partner component unchanged does not count', () => {
  const record = changed((r) => removeFromDiff(r, campaign.target_component));
  assert.equal(verdict(record), 'partner_state_unchanged');
});

test('a refused transaction does not count', () => {
  assert.equal(live('replayed-invite').receipt, null);
  assert.equal(verdict(live('replayed-invite')), 'not_committed');
  assert.equal(verdict(live('second-invite')), 'not_committed');
});

test('a committed fee intent with a failed main intent does not count', () => {
  const refused = live('refused-refund');
  assert.equal(decodeReceipt(refused.receipt).outcome, 'FeeIntentCommit');
  assert.equal(verdict(refused), 'not_committed');
  const record = changed((r) => {
    const bytes = Buffer.from(r.receipt, 'base64');
    assert.deepEqual([...bytes.subarray(0, 4)], [0x87, 0x82, 0x00, 0x80]);
    bytes[2] = 1;
    r.receipt = bytes.toString('base64');
  });
  assert.equal(verdict(record), 'not_committed');
});

test('an event from another component or template does not count', () => {
  const other = 'ab'.repeat(32);
  const judgeWith = (change) => judge(live(FIRST), [{ ...campaign, ...change }]).verdict;
  assert.equal(judgeWith({ sponsor: `component_${other}` }), 'no_registered_campaign');
  assert.equal(judgeWith({ sponsor_template: `template_${other}` }), 'no_registered_campaign');
  assert.equal(judgeWith({ network_byte: 0 }), 'no_registered_campaign');
});

test('an unregistered target, method or fee vault does not count', () => {
  const other = 'ab'.repeat(32);
  const judgeWith = (change) => judge(live(FIRST), [{ ...campaign, ...change }]).verdict;
  assert.equal(judgeWith({ target_component: `component_${other}` }), 'target_not_registered');
  assert.equal(judgeWith({ allowed_methods: ['other'] }), 'target_not_registered');
  assert.equal(judgeWith({ campaign_id: 8 }), 'target_not_registered');
  assert.equal(judgeWith({ fee_vault: `vault_${other}` }), 'fee_not_paid_by_campaign');
});

test('a transaction signed by someone other than the recorded user does not count', () => {
  const record = changed((r) => {
    Object.values(r.transaction.transaction.transaction)[0].seal_signature.public_key = 'ab'.repeat(32);
  });
  assert.equal(verdict(record), 'user_is_not_the_signer');
  const cosigned = changed((r) => body(r).signatures.push({ public_key: 'ab'.repeat(32) }));
  assert.equal(verdict(cosigned), 'user_is_not_the_signer');
});

test('an account disclosed in EXCLUDED_ACCOUNTS.md does not count', () => {
  const { counted, transactions: [t] } = count([live(FIRST)], campaigns, excludedKeys(read('EXCLUDED_ACCOUNTS.md')));
  assert.equal(counted, 0);
  assert.equal(t.verdict, 'excluded_account');
});

test('a key counts once, and the order of the files does not matter', () => {
  const again = changed((r) => { r.transaction.transaction.transaction_id = 'f'.repeat(64); });
  const one = count([live(FIRST), again], campaigns, nobody);
  assert.equal(one.counted, 1);
  assert.deepEqual(one.verdicts, { counted: 1, repeated_user: 1 });
  assert.deepEqual(count([again, live(FIRST)], campaigns, nobody), one);
});

test('a damaged or missing receipt is an error, not a zero', () => {
  const early = changed((r) => { r.receipt = null; });
  assert.throws(() => judge(early, campaigns), /saved before it was final/);
  const record = changed((r) => { r.receipt = r.receipt.slice(0, 200); });
  assert.throws(() => judge(record, campaigns), /CBOR/);
});
