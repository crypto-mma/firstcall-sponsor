// Builds web/data.json, the only data the web app reads, from the evidence and the parser. It needs no network, and the
// same evidence always gives the same bytes. Any claim the evidence does not support is an error here, not on the page.

import assert from 'node:assert/strict';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { count, excludedKeys } from '../bench/count.mjs';
import { cbor, decodeReceipt } from '../bench/receipt.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const json = (path) => JSON.parse(read(path));

const COMPUTE_LIMIT = 32_000_000;
const ALLOW_ALL = JSON.stringify([0, []]);

const intent = (record) => Object.values(record.transaction.transaction.transaction)[0].body.transaction;
const substate = (path) => {
  const saved = json(`evidence/state/${path}.json`);
  return { ...saved, value: saved.status === 200 ? cbor(Buffer.from(saved.body.state.up.substate, 'base64')) : null };
};
/** Balance of a saved fungible vault: `[2, [[[kind, [resource, balance, locked]], ...]]]`. */
const vault = (path) => {
  const { body, value: [, [[[, [resource, balance]]]]] } = substate(path);
  return { resource: resource.toString('hex'), version: body.version, balance, ...body.proof.anchor };
};
const reading = ({ version, balance, epoch, height }) => ({ version, balance, epoch, height });

function buildCampaign() {
  const [campaign] = json('bench/campaigns.json');
  const create = json('evidence/setup/create-campaign.json');
  const call = intent(create).instructions.find((i) => i.CallFunction?.function === 'new').CallFunction;
  assert.equal(`template_${call.address}`, campaign.sponsor_template);
  const [operator, , , , , , maxFee, epochCap, totalCap, expiry] = call.args.map(
    (a) => a.Literal && cbor(Buffer.from(a.Literal, 'hex')),
  );
  return {
    ...campaign,
    created_by: create.transaction.transaction.transaction_id,
    operator: operator.toString('hex'),
    max_fee_per_call: maxFee,
    epoch_cap: epochCap,
    total_cap: totalCap,
    expiry_epoch: expiry,
  };
}

/** One saved transaction, with its receipt decoded. */
function load(file) {
  const record = json(`evidence/${file}.json`);
  const { transaction_id: id, created_at: created, summary, rejected_reason: rejected } = record.transaction.transaction;
  const receipt = record.receipt && decodeReceipt(record.receipt);
  return { id, file: `evidence/${file}.json`, created, finalized: summary?.finalized_at ?? null, rejected, receipt, record };
}

function buildFirstCall(campaign) {
  const tx = load('esmeralda/first-call');
  const before = vault('sponsor-vault-before');
  const after = vault('sponsor-vault-after-first-call');
  const missing = substate('user-account-before');
  const account = substate('user-account-after');
  const chips = vault('user-chips-vault');
  const log = read('evidence/logs/first-call.log');
  const compute = Number(log.match(/ total=(\d+)/)[1]);
  const { fee_instructions: steps } = intent(tx.record);
  const feeOffered = cbor(Buffer.from(steps[2].CallMethod.args[6].Literal, 'hex'));
  const partner = tx.receipt.upped.find((s) => s.id === campaign.target_component);

  assert.ok(log.includes(tx.id));
  assert.equal(tx.receipt.outcome, 'Commit');
  assert.equal(missing.status, 404);
  assert.equal(missing.path, account.path);
  assert.equal(before.balance - after.balance, tx.receipt.feePaid);
  // The account is `[..., [[{ resource: vault }, ...]]]` and holds this one vault.
  const vaults = Object.values(account.value[1][0][1][0][0]);
  assert.equal(vaults.length, 1);
  const chipsVault = `vault_${vaults[0].toString('hex')}`;
  assert.equal(substate('user-chips-vault').path, `/substates/${chipsVault}`);
  assert.notEqual(chips.resource, before.resource);

  return {
    id: tx.id,
    created: tx.created,
    finalized: tx.finalized,
    epoch: tx.receipt.epoch,
    outcome: tx.receipt.outcome,
    user: Object.values(tx.record.transaction.transaction.transaction)[0].seal_signature.public_key,
    account: account.path.replace('/substates/', ''),
    account_status_before: missing.status,
    chips_vault: chipsVault,
    chips: chips.balance,
    compute,
    compute_limit: COMPUTE_LIMIT,
    fee_offered: feeOffered,
    fee_paid: tx.receipt.feePaid,
    vault_before: reading(before),
    vault_after: reading(after),
    partner_version: partner.version,
    upped: tx.receipt.upped,
  };
}

function buildRefusals(campaign) {
  return json('evidence/refusals.json').map(({ file, ...about }) => {
    const tx = load(file);
    // An aborted transaction carries its reason. One that failed in its main intent does not: the reason is in the
    // sender's log, and the receipt proves that only its own fee was paid.
    const log = tx.rejected ? null : `evidence/logs/${file.split('/')[1]}.log`;
    const raw = tx.rejected ?? read(log).match(/^abort (.*)$/m)[1];
    if (log) {
      assert.ok(read(log).includes(tx.id));
      assert.equal(tx.receipt.outcome, 'FeeIntentCommit');
      assert.ok(!tx.receipt.upped.some((s) => s.id === campaign.fee_vault));
    } else {
      assert.equal(tx.receipt, null);
    }
    return {
      ...about,
      id: tx.id,
      created: tx.created,
      outcome: log ? 'FeeIntentCommit' : 'Abort',
      reason: raw.replace(/^Execution failure \(\w+\): At instruction #\d+: (Template error: )?/, ''),
      raw_reason: raw,
      reason_from: log ?? tx.file,
      own_fee: tx.receipt?.feePaid ?? null,
    };
  });
}

/** The vault was read after the ninth refusal, and its next version was written by a later transaction. */
function buildVaultProof(campaign, refusals) {
  const read1 = vault('sponsor-vault-after-first-call');
  const read2 = vault('sponsor-vault-after-refusals');
  const next = load('esmeralda/appended');
  const nextVersion = next.receipt.upped.find((s) => s.id === campaign.fee_vault).version;
  assert.deepEqual([read2.version, read2.balance], [read1.version, read1.balance]);
  assert.equal(nextVersion, read2.version + 1);
  for (const { created } of refusals) assert.ok(created < next.created);
  return { before: reading(read1), after: reading(read2), next: { id: next.id, created: next.created, version: nextVersion } };
}

function buildMainnet() {
  const template = json('evidence/mainnet/ootlebook-chips-template.json');
  const component = json('evidence/mainnet/ootlebook-chips-component.json');
  const [, [[[address, , [methods, otherwise]], [[, , amount, perEpoch]]]]] = cbor(
    Buffer.from(component.body.state.up.substate, 'base64'),
  );
  const claim = template.body.definition.V2.functions.find((f) => f.name === 'claim');
  assert.ok(template.path.endsWith(address.toString('hex')));
  return {
    indexer: 'https://indexer-a.ootle.tari.com',
    component: component.path.replace('/substates/', ''),
    template: `template_${address.toString('hex')}`,
    abi: claim,
    checks: {
      takes_no_arguments: claim.arguments.length === 0,
      returns_one_bucket: claim.output.WellKnown === 'Bucket',
      can_change_state: claim.kind.Method === 'RefMut',
      open_to_all: Object.keys(methods).length === 0 && JSON.stringify(otherwise) === ALLOW_ALL,
    },
    chips_per_claim: amount,
    claims_per_epoch: perEpoch,
  };
}

export function buildData() {
  const campaign = buildCampaign();
  const refusals = buildRefusals(campaign);
  const bench = json('bench/results.json');
  const benchRecords = bench.transactions.map((t) => json(`evidence/esmeralda/${t.file}`));
  const { transactions, ...preview } = count(benchRecords, json('bench/campaigns.json'), new Set());
  const exclusions = read('EXCLUDED_ACCOUNTS.md');
  const excluded = Array.from(exclusions.matchAll(/^\| (\w+) \| `([0-9a-f]{64})` \| (.+) \|$/gm), ([, network, key, role]) => ({
    network,
    key,
    role,
  }));
  assert.deepEqual(new Set(excluded.map((e) => e.key)), excludedKeys(exclusions));

  const files = [...bench.transactions.map((t) => `esmeralda/${t.file}`), ...json('evidence/refusals.json').map((r) => `${r.file}.json`)];
  const records = {};
  for (const file of files) {
    const { id, record, receipt } = load(file.replace('.json', ''));
    records[id] = { file: `evidence/${file}`, transaction: record.transaction, receipt: record.receipt, decoded: receipt };
  }
  return {
    repo: 'https://github.com/crypto-mma/firstcall-sponsor',
    indexer: 'https://ootle-indexer-a.tari.com',
    campaign,
    first_call: buildFirstCall(campaign),
    refusals,
    vault_proof: buildVaultProof(campaign, refusals),
    bench,
    preview: { ...preview, transactions },
    excluded,
    mainnet: buildMainnet(),
    records,
  };
}

export const serialize = (data) => JSON.stringify(data, null, 1) + '\n';

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL('web/data.json', root), serialize(buildData()));
  console.log('web/data.json');
}
