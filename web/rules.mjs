// The checks `first_call` makes, in the order the template makes them, for the page's "try a call" form. Each reason is
// the template's own text. A test compares the order and the text with templates/firstcall_sponsor/src/lib.rs.

export const RULES = [
  { reason: 'invite expired', refuses: (call) => call.invite === 'expired' },
  { reason: 'target method is not allowlisted', refuses: (call, campaign) => !campaign.allowed_methods.includes(call.method) },
  { reason: 'invalid operator signature', refuses: (call) => call.invite === 'forged' },
  { reason: 'signer is excluded', refuses: (call) => call.key === 'excluded' },
  {
    reason: 'fee is over the per-call cap',
    refuses: (call, campaign) => !(call.fee > 0 && call.fee <= campaign.max_fee_per_call),
  },
  { reason: 'Duplicate NFT token id: u64', refuses: (call) => call.invite === 'used' },
  { reason: 'Duplicate NFT token id: uuid', refuses: (call) => call.key === 'served' },
];

/** The reason the sponsor refuses `call`, or null if it runs it. */
export const refusalOf = (call, campaign) => RULES.find((rule) => rule.refuses(call, campaign))?.reason ?? null;
