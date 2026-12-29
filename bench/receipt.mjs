// Decodes the parts of an Ootle transaction receipt the bench needs. The indexer serves a receipt as base64 CBOR,
// laid out as in crates/engine_types/src/transaction_receipt.rs of tari-ootle.

const KINDS = ['component', 'resource', 'vault', 'tombstone', 'nft', 'txreceipt', 'template', 'feepool', 'utxo', 'output'];
const OUTCOMES = ['Commit', 'FeeIntentCommit'];
const NFT_IDS = ['uuid', 'str', 'u32', 'u64'];

/** Plain CBOR to JS values. Tags are dropped, integers over 2^53 become BigInt, maps become objects. */
export function cbor(bytes) {
  let at = 0;
  const take = (n) => {
    if (at + n > bytes.length) throw new Error('CBOR ends early');
    return bytes.subarray(at, (at += n));
  };
  const length = (info) => {
    if (info < 24) return info;
    if (info === 24) return take(1)[0];
    if (info === 25) return take(2).readUInt16BE();
    if (info === 26) return take(4).readUInt32BE();
    if (info === 27) {
      const n = take(8).readBigUInt64BE();
      return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n;
    }
    throw new Error(`CBOR length ${info} is not supported`);
  };
  const item = () => {
    const head = take(1)[0];
    const [major, info] = [head >> 5, head & 31];
    if (major === 7) {
      if (info === 20 || info === 21) return info === 21;
      if (info === 22 || info === 23) return null;
      throw new Error(`CBOR simple value ${info} is not supported`);
    }
    const n = length(info);
    switch (major) {
      case 0: return n;
      case 1: return -1 - Number(n);
      case 2: return Buffer.from(take(n));
      case 3: return take(n).toString('utf8');
      case 4: return Array.from({ length: n }, item);
      case 5: return Object.fromEntries(Array.from({ length: n }, () => [item(), item()]));
      default: return item();
    }
  };
  const value = item();
  if (at !== bytes.length) throw new Error('CBOR has trailing bytes');
  return value;
}

/** `[kind, [address]]` to the indexer's text form, such as `component_1a2b` or `nft_1a2b_u64_1`. */
function substateId([kind, [address]]) {
  const name = KINDS[kind] ?? `kind${kind}`;
  const text = (value) => (Buffer.isBuffer(value) ? value.toString('hex') : value);
  if (name === 'nft') {
    const [resource, [idKind, [id]]] = address;
    return `nft_${text(resource)}_${NFT_IDS[idKind]}_${text(id)}`;
  }
  return `${name}_${Buffer.isBuffer(address) ? text(address) : JSON.stringify(address)}`;
}

export function decodeReceipt(base64) {
  const [[outcome], [upped], , events, [, feePaid], epoch] = cbor(Buffer.from(base64, 'base64'));
  return {
    outcome: OUTCOMES[outcome] ?? `outcome${outcome}`,
    epoch,
    feePaid,
    upped: upped.map(([id, version, hash]) => ({ id: substateId(id), version, hash: hash.toString('hex') })),
    events: events.map(([id, template, topic, payload]) => ({
      substate: id && substateId(id),
      template: template.toString('hex'),
      topic,
      payload,
    })),
  };
}
