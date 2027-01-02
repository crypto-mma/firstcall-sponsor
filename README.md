# FirstCall Sponsor

A Tari Ootle template that pays the network fee of a new user's first call to a partner's component. The user needs no
TARI and no account. An operator funds a campaign, signs single-use invites off chain, and can get back only what is left
after the campaign expires.

`web` is a page that shows the live testnet proof, the refused attacks and the count of real users. Run `make serve` and
open http://127.0.0.1:8080.

Prototype. It has run in the Ootle engine and on the Esmeralda testnet, never on mainnet, and nobody has audited it.

## How it works

The user signs one transaction. Its fee intent has five instructions and its main intent is empty:

1. `CreateAccount` for the user's key
2. put the account on the workspace
3. `first_call` on the sponsor component
4. put the returned item on the workspace
5. `deposit` the item in the account

Inside `first_call` the sponsor checks the invite and the caps, burns a receipt for the invite and one for the user's key,
calls the partner, and pays the fee from its vault. All of it is one intent. If the partner call fails, the network
rejects the transaction, and the budget and the invite stay as they were.

The engine gives a fee intent 32,000,000 points of compute before a fee is paid. A sponsored `claim` uses about 11% of
that, account creation included.

## What the template enforces

| Rule | How |
| --- | --- |
| The user never receives TARI | the vault has two exits, `pay_fee` and `refund_expired`; a partner that returns TARI is refused |
| Only the registered partner and methods | fixed when the campaign is created, and signed into each invite |
| One use per invite, one call per key | each success mints and burns a receipt with that id; a second mint of the same id fails |
| Per-call, epoch and total caps | the whole offered fee is checked against the caps before the partner runs |
| Invite and campaign expiry | checked against the current epoch |
| Refund | operator badge only, after expiry only, to the account registered at creation |

Nobody owns the component, so the operator cannot change the rules after creation.

## Limits

- A sponsored method takes no arguments and returns one bucket.
- An invite names no recipient. Whoever holds it first can use it, once.
- A user can append instructions to the main intent. The sponsor then pays for them too, up to the fee offered in the
  call, which `max_fee_per_call` limits. The parser does not count such a transaction.
- One key gets one call, but one person can hold many keys. The operator decides who gets an invite.
- One component is one campaign.

## Run it

You need Rust through `rustup` (the version is pinned) with the `wasm32-unknown-unknown` target, and Node 22 or later.

```
make test      # engine tests, parser tests, web tests, hygiene check
make bench     # replays evidence/esmeralda offline, then writes bench/results.json and web/data.json
make serve     # the web page at http://127.0.0.1:8080
```

`tools/live` sends the same transactions to Esmeralda. It cannot sign for mainnet. Keys stay in the directory named by
`FIRSTCALL_KEYS`, outside this repository.

## What counts as a sponsored first call

`bench/count.mjs` reads what the public indexer serves: the transaction and its receipt. It counts a transaction only if

- it committed, and its one `first_call` event comes from a registered campaign,
- the partner and method in the event are the registered ones,
- the user in the event sealed the transaction, with no other signer,
- the fee intent is exactly the five instructions above and the main intent is empty,
- the campaign's vault paid the fee,
- `diff_summary.upped` contains the partner component, so the call changed its state,
- the key is not in `EXCLUDED_ACCOUNTS.md` and has not been counted before.

## What ran on Esmeralda

Epoch 14231. The tTARI came from burning testnet XTM that we mined, so it cost nothing.

| | |
| --- | --- |
| Sponsor component | `component_d716d35b368224a3d0c1cd77e3d9d102f53451f049347f2127a7f63211d84b92` |
| Partner component | `component_c8f395e69805b840a6ab82861478c5acceceb638e2cec86193fd59df529521c2` |
| Sponsored first call | `a601b0dd11b866029d5d4ceb49998102f3b403144c578474b218e45551aed95d` |
| Compute | 3,464,738 of 32,000,000 points (10.8%) |
| Fee | 10,309 microtari, all from the campaign's vault (5,000,000 to 4,989,691) |

The user's account did not exist before the call. After it, the account holds one vault, with the partner's chips and no
TARI. The partner is our own copy of OotlebookChips, because the original is only on mainnet.

These were refused on the same campaign, and none of them changed its vault:

| Attempt | Transaction | Reason given by the network |
| --- | --- | --- |
| Invite 1 used again by another key | `99070294b9753c69f95a7f0c5aaa68a694daa69affd94824fd85864c6a974a65` | `Duplicate NFT token id: u64_1` |
| Second invite for a key that had its call | `773fe865a2ae3a5b677d48d91eedbb7d9590b2bb6920c65129fd137ee78fe518` | `Duplicate NFT token id: uuid_6ee95c53...` |
| Method that is not on the list | `ac1ea44d3e1f6deb8c550278f9f1a6a6798dcab08de475a20faad0c2249d45d4` | `target method is not allowlisted` |
| Fee over the per-call cap | `f5377fe69192914f609d5a341c9068c2179ccbdcb2723c92481183464a343e4c` | `fee is over the per-call cap` |
| Invite signed by someone else | `6b0ae8375cf17ae371c27fb76422276393fca67b666ad9a1df22af3a91639222` | `invalid operator signature` |
| Expired invite | `e94e7a0bb6205dc20c16c49601a7436976b93abb0467be240584901f3fae7a84` | `invite expired` |
| Key on the campaign's exclusion list | `ecce8c4745587a31c05b183d7269568d862622a36758def033a0c47ce2c5c797` | `signer is excluded` |
| Refund before expiry, by the operator | `a81bb48a296f7f3cd1622795ad4868376b9daee1d122b37e7d805c33a2cde530` | `campaign has not expired` |
| Refund by another key | `66918a49dd5b70e941c99b4cb9fb477ca371d56913c95feb4674293370fecacc` | `Access Denied` |

`make bench` replays nine saved transactions: the first call, the first two refusals, the early refund, two plain
transfers, a direct partner call, a first call with an appended instruction, and the slot request described below. It
counts zero, because we hold the test users' keys and they are in `EXCLUDED_ACCOUNTS.md`. The tests show that the first
call and the slot request each count when that list is empty. The parser's other rules, such as "the partner must have changed", are tested by changing the real record.

## Request-card companion demo

`templates/request_card_companion` is a small component where a key can ask an artist for a slot, once. `request_slot()`
takes no arguments and returns one card, a non-fungible token. This is a standalone demo on Esmeralda. It is not an
integration with Frisket or with any other desk, and it has never been on mainnet.

What a card does and does not say:

- The companion calls no other component. It does not read a desk's `open` state, so it cannot tell whether the artist
  takes commissions. The label on a card is text we chose, and nothing checks it. Here it is `demo desk`.
- One request per key is not one request per person, because one person can hold many keys. A card means "someone asked".
  The number of cards is not a measure of demand.
- The number of cards is capped when the component is created, here at 100. Anyone can use them up with new keys.

Anyone can call `request_count()`, `has_requested(key)` and `target_label()` to read its state.

A new key with no account and no TARI asked for a slot in epoch 14351, and a FirstCallSponsor campaign paid the fee:

| | |
| --- | --- |
| Companion template | `template_9a9a8fdf2067a30b205c02f688896505f823db931eafcb929d60549191cc4de1` |
| Companion component | `component_4285403aff62634474cadfd4c172668a19206f9b8346207975fdc47ef571cf21` |
| Sponsor component | `component_2052abe8e3308c75da15fc9fb76f0b214c25ab0911b4797af09d5def68c501c3` |
| Campaign created by | `c4dbfccba5066534686c6c25b6763111d450540f8bfa03ff04abc865d9bed880` |
| Sponsored `request_slot` | `2573a46f6a1c27523d8b5c2e13f9fa9f0537be55d599e9d425da9a4ef78a7da5` |
| Compute | 3,406,287 of 32,000,000 points (10.6%) |
| Fee | 10,221 microtari, all from the campaign's vault (5,000,000 to 4,989,779) |

The user's account did not exist before the call (HTTP 404). After it, the account holds one vault, with card 1 in it and
no TARI.

Then the same key asked again through a second campaign, so that the sponsor had no reason to refuse. The companion
refused it with `this key already has a request card`, and the network aborted the transaction:
`75d73c6190cdbba29e0097eaa6697feb56d62b01b1cd4c60d8ab65c6de54ecce`.

The indexer drops transaction bodies after about 50 epochs. Our copies are
[the sponsored request](evidence/esmeralda/request-slot.json), [the refused repeat](evidence/refused/request-slot-duplicate.json)
and the `request-card-*` files in [evidence/state](evidence/state) and [evidence/setup](evidence/setup).
`bench/test/request-card.test.mjs` checks the numbers above against them.

## Layout

- `templates/firstcall_sponsor`: the sponsor
- `templates/partner_chips`: OotlebookChips, the partner used here, copied from
  `alex3000-ai/ootlebook` at `75f145f` with only a credit comment added (MIT, see `NOTICE`)
- `templates/hostile_partner`: a misbehaving partner for the tests. Never publish it.
- `templates/request_card_companion`: the standalone request-card demo, with its unit tests
- `engine-tests`: 24 tests that run the built WASM files in the Ootle engine
- `tools/live`: the Esmeralda command line tool
- `bench`: the receipt parser and its tests
- `evidence`: what the indexer served for each transaction, the state before and after, and the logs of the tool
- `scripts/web-data.mjs`: builds `web/data.json` from the evidence, and fails if the evidence does not support a claim
- `web`: the page, plain HTML and JavaScript with no build step. `.github/workflows/pages.yml` publishes it to GitHub Pages
  when it is started by hand.

MIT license.
