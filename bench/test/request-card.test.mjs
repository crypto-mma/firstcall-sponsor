// Checks what the README says about the request-card companion demo against the saved evidence.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { judge } from '../count.mjs';
import { cbor, decodeReceipt } from '../receipt.mjs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const json = (path) => JSON.parse(read(path));
const campaigns = json('bench/campaigns.json');
const campaign = campaigns.find((c) => c.allowed_methods.includes('request_slot'));
const request = json('evidence/esmeralda/request-slot.json');
const receipt = decodeReceipt(request.receipt);
const call = judge(request, campaigns);

const state = (name) => {
  const { path, status, body } = json(`evidence/state/request-card-${name}.json`);
  return { id: path.replace('/substates/', ''), status, value: status === 200 ? cbor(Buffer.from(body.state.up.substate, 'base64')) : null };
};
const hex = (id) => id.split('_')[1];
/** `[cards, target_label, max_requests, requesters]` of the companion. */
const companion = (name) => {
  const { id, value } = state(name);
  assert.equal(id, campaign.target_component);
  const [cards, label, max, requesters] = value[1][0][1][0];
  return { cards: cards.toString('hex'), label, max, requesters: requesters.map((key) => key.toString('hex')) };
};

test('the sponsored request is a valid first call that changed the companion', () => {
  assert.equal(receipt.outcome, 'Commit');
  assert.equal(call.verdict, 'ok');
  assert.equal(call.partner, campaign.target_component);
  assert.ok(receipt.upped.some((s) => s.id === campaign.target_component));
});

test('the campaign vault paid the exact fee', () => {
  const balance = (name) => {
    const { id, value: [, [[[, [, amount]]]]] } = state(name);
    assert.equal(id, campaign.fee_vault);
    return amount;
  };
  assert.equal(balance('sponsor-vault-before') - balance('sponsor-vault-after'), call.fee_paid);
});

test('the account did not exist before, and after it holds one vault with the card in it', () => {
  const [before, after, vault, token] = ['account-before', 'account-after', 'user-vault', 'token'].map(state);
  assert.equal(before.status, 404);
  assert.equal(before.id, after.id);
  const vaults = Object.values(after.value[1][0][1][0][0]);
  assert.deepEqual(vaults.map((v) => `vault_${v.toString('hex')}`), [vault.id]);
  const [, [[[, [resource, ids]]]]] = vault.value;
  const { cards } = companion('component-after');
  assert.equal(resource.toString('hex'), cards);
  assert.equal(ids.length, 1);
  assert.equal(token.id, `nft_${cards}_u64_1`);
  assert.ok(receipt.upped.some((s) => s.id === token.id));
});

test('the companion recorded the key once, and refused it the second time', () => {
  assert.deepEqual(companion('component-before').requesters, []);
  assert.deepEqual(companion('component-after').requesters, [call.user]);
  assert.deepEqual(companion('component-after-duplicate'), companion('component-after'));

  const repeat = json('evidence/refused/request-slot-duplicate.json');
  const { rejected_reason: reason, transaction } = repeat.transaction.transaction;
  assert.equal(repeat.receipt, null);
  assert.equal(Object.values(transaction)[0].seal_signature.public_key, call.user);
  assert.ok(reason.includes(campaign.target_component));
  assert.match(reason, /this key already has a request card$/);
});

test('the README gives the saved ids and numbers', () => {
  const section = read('README.md').split('## Request-card companion demo')[1].split('\n## ')[0];
  const compute = Number(read('evidence/logs/request-slot.log').match(/ total=(\d+)/)[1]);
  const { label, max } = companion('component-after');
  const created = json('evidence/setup/create-request-card.json');
  const template = json('evidence/setup/publish-request-card.json');
  const campaignTx = json('evidence/setup/create-request-card-campaign.json').transaction.transaction.transaction_id;
  const repeat = json('evidence/refused/request-slot-duplicate.json').transaction.transaction.transaction_id;
  const published = decodeReceipt(template.receipt).upped.find((s) => s.id.startsWith('template_')).id;
  assert.ok(decodeReceipt(created.receipt).upped.some((s) => s.id === campaign.target_component));
  assert.ok(JSON.stringify(created).includes(hex(published)));
  for (const text of [published, campaign.target_component, campaign.sponsor, campaignTx, call.id, repeat, label, `at ${max}.`]) {
    assert.ok(section.includes(text), text);
  }
  for (const n of [compute, call.fee_paid]) assert.ok(section.includes(n.toLocaleString('en-US')), String(n));
  assert.ok(section.includes(`epoch ${call.epoch}`));
});
