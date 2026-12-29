// Saves one transaction as the public indexer serves it: node bench/fetch.mjs <transaction id> <name> [folder]
// The folder is one in evidence/, by default esmeralda, the one `make bench` replays.
// The indexer keeps a transaction's body for about 50 epochs, so save it soon after it is final.

import { writeFileSync } from 'node:fs';

const INDEXER = 'https://ootle-indexer-a.tari.com';
const [id, name, folder = 'esmeralda'] = process.argv.slice(2);
if (!/^[0-9a-f]{64}$/.test(id ?? '') || ![name ?? '', folder].every((part) => /^[a-z0-9-]+$/.test(part))) {
  console.error('usage: node bench/fetch.mjs <transaction id> <name> [folder]');
  process.exit(2);
}

async function get(path) {
  const response = await fetch(INDEXER + path);
  return { status: response.status, body: await response.json() };
}

// The indexer can serve a new transaction a few seconds before its receipt. Only an aborted one never gets a receipt.
let record;
for (let tries = 10; ; tries--) {
  const transaction = await get(`/transactions/${id}`);
  if (transaction.status !== 200) throw new Error(`transaction: HTTP ${transaction.status}`);
  const receipt = await get(`/transaction-receipts/${id}`);
  if (receipt.status !== 200 && receipt.status !== 404) throw new Error(`receipt: HTTP ${receipt.status}`);
  record = { transaction: transaction.body, receipt: receipt.body.receipt ?? null };
  if (record.receipt || transaction.body.transaction.rejected_reason) break;
  if (tries === 0) throw new Error('not final yet');
  await new Promise((resolve) => setTimeout(resolve, 2000));
}

const file = `evidence/${folder}/${name}.json`;
writeFileSync(new URL(`../${file}`, import.meta.url), JSON.stringify(record, null, 1) + '\n');
console.log(file);
