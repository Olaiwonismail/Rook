/**
 * The contract's types as XDR, and the exact bytes each key signs.
 * Mirrors `contracts/types/src/lib.rs`.
 */
import { Address, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk/base";
import { contracts, network } from "./config";
import { sha256, text } from "./bytes";

export const address = (a: string) => new Address(a).toScVal();
export const bytes = (b: Uint8Array) => nativeToScVal(b, { type: "bytes" });
export const symbol = (s: string) => nativeToScVal(s, { type: "symbol" });
export const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
export const u64 = (n: number) => nativeToScVal(n, { type: "u64" });
export const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
export const vec = (items: xdr.ScVal[]) => xdr.ScVal.scvVec(items);

/** A contract struct: a map whose keys are in alphabetical order. */
export const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((key) => new xdr.ScMapEntry({ key: symbol(key), val: fields[key]! })),
  );

export interface SpendKey {
  verifier: string;
  key: Uint8Array;
}

export interface Keys {
  spend: SpendKey;
  backups: [Uint8Array, Uint8Array];
}

export type Action =
  | { type: "Rotate" }
  | { type: "SetLimit"; token: string; daily: bigint }
  | { type: "SetDelays"; queue: number; takeover: number };

export type Order =
  | { type: "Takeover"; spend: SpendKey; nextBackup: Uint8Array }
  | { type: "TwoKeys"; action: Action; next: Keys };

export const mlDsa = (hash: Uint8Array): SpendKey => ({
  verifier: contracts.mlDsaVerifier,
  key: hash,
});

export const spendKeyVal = (k: SpendKey) =>
  struct({ verifier: address(k.verifier), key: bytes(k.key) });

export const keysVal = (k: Keys) =>
  struct({ spend: spendKeyVal(k.spend), backups: vec(k.backups.map(bytes)) });

export function actionVal(action: Action): xdr.ScVal {
  switch (action.type) {
    case "Rotate":
      return vec([symbol("Rotate")]);
    case "SetLimit":
      return vec([symbol("SetLimit"), address(action.token), i128(action.daily)]);
    case "SetDelays":
      return vec([symbol("SetDelays"), u64(action.queue), u64(action.takeover)]);
  }
}

export const orderVal = (order: Order) =>
  order.type === "Takeover"
    ? vec([symbol("Takeover"), spendKeyVal(order.spend), bytes(order.nextBackup)])
    : vec([symbol("TwoKeys"), actionVal(order.action), keysVal(order.next)]);

/** The 32 bytes a backup signs. Computed here, never taken from a server. */
export function orderDigest(
  account: string,
  order: Order,
  rook = contracts.rook,
  passphrase = network.passphrase,
): Uint8Array {
  const message = struct({
    network: bytes(hash(passphrase)),
    rook: address(rook),
    account: address(account),
    order: orderVal(order),
  });
  return sha256(text("ROOK-ORDER-V1"), message.toXdr());
}

/** The id of the account's only rule. */
const RULE = 0;

/**
 * The account's signature over one authorization payload, made by the spending
 * key. Without a key it is an empty signature, which only a queued payment
 * whose wait has ended will accept.
 */
export function accountSignature(
  account: string,
  payload: Uint8Array,
  sign: ((digest: Uint8Array) => Uint8Array) | null,
): xdr.ScVal {
  const ruleIds = vec([u32(RULE)]);
  const signers: xdr.ScMapEntry[] = [];
  if (sign) {
    const digest = sha256(
      struct({
        account: address(account),
        signature_payload: bytes(payload),
        context_rule_ids: ruleIds,
      }).toXdr(),
    );
    const rookSigner = vec([
      symbol("External"),
      address(contracts.rook),
      bytes(address(account).toXdr()),
    ]);
    signers.push(new xdr.ScMapEntry({ key: rookSigner, val: bytes(sign(digest)) }));
  }
  return struct({ context_rule_ids: ruleIds, signers: xdr.ScVal.scvMap(signers) });
}
