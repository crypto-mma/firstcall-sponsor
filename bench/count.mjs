// Decides which transactions are sponsored first calls. A transaction counts only if every rule holds; otherwise it is
// reported with the first rule it breaks.

import { decodeReceipt } from './receipt.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const saved = (key) => ({ PutLastInstructionOutputOnWorkspace: { key } });

/** The signed transaction inside the indexer's `/transactions/{id}` answer, whichever schema version it has. */
function signed({ transaction: { transaction_id: id, transaction } }) {
  const [{ body, seal_signature: seal }] = Object.values(transaction);
  return { id, ...body.transaction, cosigners: body.signatures, signer: seal.public_key };
}

/** The five fee instructions of a sponsored first call, and nothing else. */
function isFirstCall(instructions, sponsor, user) {
  const [create, account, call, item, deposit, ...rest] = instructions;
  return (
    rest.length === 0 &&
    create?.CreateAccount?.owner_public_key === user &&
    same(account, saved(0)) &&
    same(call?.CallMethod?.call, { Address: sponsor }) &&
    call.CallMethod.method === 'first_call' &&
    same(item, saved(1)) &&
    same(deposit, {
      CallMethod: { call: { Workspace: 0 }, method: 'deposit', args: [{ Workspace: { id: 1, offset: null } }] },
    })
  );
}

/**
 * Judges one record, `{ transaction, receipt }` as the indexer served them, against the registered campaigns.
 * Returns `{ id, verdict }`, plus the call's details when the verdict is `ok`.
 */
export function judge(record, campaigns) {
  const tx = signed(record.transaction);
  const verdict = (reason) => ({ id: tx.id, verdict: reason });

  if (!record.receipt) {
    if (!record.transaction.transaction.rejected_reason) throw new Error(`${tx.id}: saved before it was final`);
    return verdict('not_committed');
  }
  const receipt = decodeReceipt(record.receipt);
  if (receipt.outcome !== 'Commit') return verdict('not_committed');

  // Any template can carry our name and emit this event, so the component and the template that emitted it must be ours.
  const events = receipt.events.filter((e) => e.topic === 'FirstCallSponsor.first_call');
  const campaign = campaigns.find(
    (c) =>
      c.network_byte === tx.network &&
      events.some((e) => e.substate === c.sponsor && `template_${e.template}` === c.sponsor_template),
  );
  if (!campaign) return verdict('no_registered_campaign');
  if (events.length !== 1) return verdict('more_than_one_first_call');

  const call = events[0].payload;
  if (
    call.campaign_id !== String(campaign.campaign_id) ||
    call.target_component !== campaign.target_component ||
    !campaign.allowed_methods.includes(call.target_method)
  ) {
    return verdict('target_not_registered');
  }
  if (call.user !== tx.signer || tx.cosigners.length !== 0) return verdict('user_is_not_the_signer');

  if (tx.instructions.length !== 0) return verdict('extra_main_instructions');
  if (!isFirstCall(tx.fee_instructions, campaign.sponsor, call.user)) return verdict('unexpected_fee_instructions');

  const payments = receipt.events.filter((e) => e.topic === 'std.vault.pay_fee');
  if (payments.length !== 1 || payments[0].substate !== campaign.fee_vault) return verdict('fee_not_paid_by_campaign');

  const partner = receipt.upped.find((s) => s.id === campaign.target_component);
  if (!partner) return verdict('partner_state_unchanged');

  return {
    ...verdict('ok'),
    epoch: receipt.epoch,
    user: call.user,
    sponsor: campaign.sponsor,
    invite: call.invite_id,
    partner: partner.id,
    partner_version: partner.version,
    fee_paid: receipt.feePaid,
  };
}

/** Public keys disclosed in EXCLUDED_ACCOUNTS.md: every 64-digit hex string in backticks. */
export function excludedKeys(markdown) {
  return new Set(Array.from(markdown.matchAll(/`([0-9a-f]{64})`/g), ([, key]) => key));
}

/** Judges all records in chain order. A key counts once over all campaigns, and a disclosed key never counts. */
export function count(records, campaigns, excluded) {
  const judged = records.map((record) => judge(record, campaigns));
  judged.sort((a, b) => (a.epoch ?? 0) - (b.epoch ?? 0) || (a.id < b.id ? -1 : 1));

  const seen = new Set();
  const transactions = judged.map((t) => {
    if (t.verdict !== 'ok') return t;
    if (excluded.has(t.user)) return { ...t, verdict: 'excluded_account' };
    if (seen.has(t.user)) return { ...t, verdict: 'repeated_user' };
    seen.add(t.user);
    return { ...t, verdict: 'counted' };
  });

  const verdicts = {};
  for (const { verdict } of transactions) verdicts[verdict] = (verdicts[verdict] ?? 0) + 1;
  return { counted: seen.size, verdicts: Object.fromEntries(Object.entries(verdicts).sort()), transactions };
}
