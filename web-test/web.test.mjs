import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { buildData, serialize } from '../scripts/web-data.mjs';
import { RULES, refusalOf } from '../web/rules.mjs';
import * as views from '../web/views.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const data = JSON.parse(read('web/data.json'));
const all = { kind: 'all', query: '' };
const rows = (html) => html.match(/<tr/g)?.length ?? 0;

test('web/data.json is what the evidence gives', () => {
  assert.equal(read('web/data.json'), serialize(buildData()));
});

test('the headline is the parser result, and the preview never replaces it', () => {
  assert.deepEqual(data.bench, JSON.parse(read('bench/results.json')));
  assert.equal(data.bench.counted, 0);
  assert.equal(data.preview.counted, 1);
  const plain = views.countHeadline(data, false);
  const preview = views.countHeadline(data, true);
  assert.match(plain, /"big">0<\/p><p>confirmed external users/);
  assert.doesNotMatch(plain, /preview/i);
  assert.ok(preview.startsWith(plain.trimEnd()));
  assert.match(preview, /Internal preview, not external users/);
  assert.equal(rows(views.countRows(data, false)), 8);
  assert.match(views.countRows(data, false), /excluded_account/);
  assert.match(views.countRows(data, true), /Counted in this preview only/);
});

test('the live proof shows the facts of the first call', () => {
  const html = views.liveProof(data);
  const id = 'a601b0dd11b866029d5d4ceb49998102f3b403144c578474b218e45551aed95d';
  for (const text of [id, '10,309', '3,464,738', '32,000,000 (10.8%)', '14231', '5,000,000', '4,989,691', 'HTTP 404']) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(html.includes(`https://ootle-indexer-a.tari.com/transactions/${id}"`));
  assert.ok(html.includes(`https://ootle-indexer-a.tari.com/transaction-receipts/${id}"`));
  assert.match(views.walkthrough(data, 4), /4\.989691/);
  assert.match(views.walkthrough(data, 0), /5\.000000/);
});

test('all nine refusals of the README are listed, with the same ids', () => {
  const refused = read('README.md').split('These were refused')[1].split('`make bench` replays')[0];
  const ids = [...refused.matchAll(/`([0-9a-f]{64})`/g)].map(([, id]) => id);
  assert.equal(ids.length, 9);
  assert.deepEqual(new Set(data.refusals.map((r) => r.id)), new Set(ids));
  const html = views.refusalRows(data, all, null, 'decoded');
  assert.equal(rows(html), 9);
  for (const id of ids) assert.ok(html.includes(id));
});

test('refusals filter by kind and by text, and open to their record', () => {
  const ids = (filter) => views.matchingRefusals(data, { ...all, ...filter }).map((r) => r.id);
  assert.deepEqual(['invite', 'rules', 'refund'].map((kind) => ids({ kind }).length), [4, 3, 2]);
  assert.equal(ids({ query: ' DUPLICATE ' }).length, 2);
  assert.equal(ids({ kind: 'refund', query: 'duplicate' }).length, 0);
  assert.match(views.refusalRows(data, { ...all, query: 'nothing like this' }, null), /No refusal matches/);
  for (const r of data.refusals) {
    const html = views.refusalRows(data, all, r.id, 'decoded');
    assert.ok(html.includes(views.escape(r.raw_reason)), r.attempt);
    assert.ok(html.includes(`/transactions/${r.id}`));
    assert.equal(html.includes(`/transaction-receipts/${r.id}`), r.outcome !== 'Abort', 'aborted transactions have no receipt');
  }
});

test('the try-a-call rules are the template’s, in its order', () => {
  const source = read('templates/firstcall_sponsor/src/lib.rs');
  const call = source.slice(source.indexOf('pub fn first_call('));
  // check_budget and the two receipts give reasons that are written elsewhere.
  const marks = {
    'fee is over the per-call cap': 'self.check_budget(',
    'Duplicate NFT token id: u64': 'NonFungibleId::from_u64(invite_id)',
    'Duplicate NFT token id: uuid': 'NonFungibleId::from_public_key(user)',
  };
  assert.ok(source.includes('"fee is over the per-call cap"'));
  const at = RULES.map((rule) => call.indexOf(marks[rule.reason] ?? `"${rule.reason}"`));
  assert.ok(at.every((position) => position > 0));
  assert.deepEqual(at, at.toSorted((a, b) => a - b));
});

test('each rule gives the reason of a live refusal', () => {
  const good = { key: 'new', invite: 'fresh', method: 'claim', fee: data.first_call.fee_offered };
  const max = data.campaign.max_fee_per_call;
  assert.equal(refusalOf(good, data.campaign), null);
  assert.equal(refusalOf({ ...good, fee: max }, data.campaign), null);
  assert.match(views.tryResult(data, good), /The sponsor runs this call/);
  assert.match(views.tryResult(data, { ...good, fee: data.first_call.fee_paid - 1 }), /The offer is too low/);
  const cases = [{ invite: 'expired' }, { method: 'new' }, { invite: 'forged' }, { key: 'excluded' }, { fee: max + 1 }, { invite: 'used' }, { key: 'served' }];
  cases.forEach((change, i) => {
    assert.equal(refusalOf({ ...good, ...change }, data.campaign), RULES[i].reason);
    assert.match(views.tryResult(data, { ...good, ...change }), /The same thing happened live/);
  });
});

test('the mainnet view claims no deployment', () => {
  const html = views.mainnet(data);
  assert.equal(html.match(/Not deployed yet/g).length, 3);
  assert.ok(html.includes('component_81f6a8212f34aab56515c4ec91ce213dd0765df1a034d1c2c961675d7a9de671'));
  assert.doesNotMatch(html, /\/transactions\//);
});

test('data is escaped', () => {
  const [first, ...rest] = data.refusals;
  const html = views.refusalRows({ ...data, refusals: [{ ...first, attempt: '<img src=x onerror="a">' }, ...rest] }, all, null);
  assert.ok(html.includes('&lt;img src=x onerror=&quot;a&quot;&gt;'));
  assert.ok(!html.includes('<img'));
});

test('the page loads nothing from another host, and every element the script needs exists', () => {
  const page = read('web/index.html');
  for (const [, url] of page.matchAll(/(?:src|rel="[a-z ]+" href)="([^"]+)"/g)) assert.doesNotMatch(url, /^(https?:)?\/\//);
  const ids = new Set([...page.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id));
  for (const [, id] of read('web/app.mjs').matchAll(/(?:\$|show)\('#([a-z-]+)[ ']/g)) assert.ok(ids.has(id), id);
  assert.ok(readdirSync(new URL('../web', import.meta.url)).includes('favicon.svg'));
});
