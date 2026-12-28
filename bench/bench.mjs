// Replays the saved receipts and writes bench/results.json. It needs no network and no keys, and the same evidence
// always gives the same bytes.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { count, excludedKeys } from './count.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

const files = readdirSync(new URL('evidence/esmeralda/', root)).filter((f) => f.endsWith('.json')).sort();
const records = files.map((f) => JSON.parse(read(`evidence/esmeralda/${f}`)));
const names = new Map(records.map((r, i) => [r.transaction.transaction.transaction_id, files[i]]));

const campaigns = JSON.parse(read('bench/campaigns.json'));
const excluded = excludedKeys(read('EXCLUDED_ACCOUNTS.md'));

const { transactions, ...summary } = count(records, campaigns, excluded);
const results = {
  network: 'esmeralda',
  ...summary,
  transactions: transactions.map((t) => ({ file: names.get(t.id), ...t })),
};
writeFileSync(new URL('bench/results.json', root), JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify({ transactions: transactions.length, ...summary }, null, 2));
