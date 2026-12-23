/** What a wallet does with a Rook account. */
import { xdr } from "@stellar/stellar-sdk/base";
import { read, send, type Authorization } from "./chain";
import { contracts } from "./config";
import {
  actionVal,
  address,
  bytes,
  i128,
  keysVal,
  orderDigest,
  spendKeyVal,
  struct,
  symbol,
  u32,
  u64,
  vec,
  type Action,
  type Keys,
  type SpendKey,
} from "./orders";
import { otsPublicKey, otsSign, type OtsKey } from "./ots";
import type { SpendingKey } from "./spending";

export interface Payment {
  id: number;
  token: string;
  to: string;
  amount: bigint;
  ready_at: bigint;
}

export interface Takeover {
  slot: number;
  spend: { verifier: string; key: Uint8Array };
  next_backup: Uint8Array;
  ready_at: bigint;
}

export interface AccountState {
  keys: { spend: { verifier: string; key: Uint8Array }; backups: Uint8Array[] };
  limits: Record<string, { daily: bigint }>;
  queue: Payment[];
  queue_delay: bigint;
  takeover_delay: bigint;
  status: ["Normal"] | ["Frozen", Takeover];
}

export interface Setup {
  spendKeyHash: Uint8Array;
  backups: [Uint8Array, Uint8Array];
  dailyLimit: bigint;
  queueDelay: number;
  takeoverDelay: number;
  salt: Uint8Array;
}

const setupVal = (s: Setup) =>
  struct({
    spend_key: bytes(s.spendKeyHash),
    backups: vec(s.backups.map(bytes)),
    limits: xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: address(contracts.token), val: i128(s.dailyLimit) }),
    ]),
    queue_delay: u64(s.queueDelay),
    takeover_delay: u64(s.takeoverDelay),
    salt: bytes(s.salt),
  });

const rook = (method: string, args: xdr.ScVal[]) => ({ contract: contracts.rook, method, args });

/** Where the account will live, before it exists. */
export const addressFor = (setup: Setup) =>
  read<string>({ contract: contracts.factory, method: "address_of", args: [setupVal(setup)] });

export const createAccount = (setup: Setup) =>
  send<string>({
    contract: contracts.factory,
    method: "create",
    args: [setupVal(setup)],
  });

export const getState = (account: string) => read<AccountState>(rook("state", [address(account)]));

export const getSpent = (account: string) =>
  read<bigint>(rook("spent", [address(account), address(contracts.token)]));

export const getBalance = (account: string) =>
  read<bigint>({ contract: contracts.token, method: "balance", args: [address(account)] });

/** Test dollars, on testnet only. */
export const getTestDollars = (account: string) =>
  send<void>({ contract: contracts.faucet, method: "drip", args: [address(account)] });

const transfer = (account: string, to: string, amount: bigint) => ({
  contract: contracts.token,
  method: "transfer",
  args: [address(account), address(to), i128(amount)],
});

const signedBy = (account: string, key: SpendingKey): Authorization => ({
  account,
  sign: key.sign,
});

/** Pays at once, within the daily limit. */
export const pay = (account: string, key: SpendingKey, to: string, amount: bigint) =>
  send<void>(transfer(account, to, amount), signedBy(account, key));

const execute = (account: string, method: string, args: xdr.ScVal[]) => ({
  contract: account,
  method: "execute",
  args: [address(contracts.rook), symbol(method), vec(args)],
});

/** Puts a payment in the queue. */
export const queuePayment = (account: string, key: SpendingKey, to: string, amount: bigint) =>
  send<void>(
    execute(account, "queue_payment", [
      address(account),
      address(contracts.token),
      address(to),
      i128(amount),
    ]),
    signedBy(account, key),
  );

export const cancelPayment = (account: string, key: SpendingKey, id: number) =>
  send<void>(
    execute(account, "cancel_payment", [address(account), u32(id)]),
    signedBy(account, key),
  );

/** Sends a queued payment whose wait has ended. No key needed. */
export const sendQueued = (account: string, payment: Payment) =>
  send<void>(transfer(account, payment.to, payment.amount), { account, sign: null });

export interface SignedTakeover {
  account: string;
  slot: number;
  spend: SpendKey;
  nextBackup: Uint8Array;
  signature: Uint8Array;
}

/**
 * Signs a takeover. This uses up the backup, so save the result before sending
 * it and only ever resend that copy.
 */
export function signTakeover(
  backup: OtsKey,
  order: Omit<SignedTakeover, "signature">,
): SignedTakeover {
  const digest = orderDigest(order.account, { type: "Takeover", ...order });
  return { ...order, signature: otsSign(backup, digest) };
}

/** Freezes the account and starts the signed takeover. */
export function startTakeover({ account, slot, spend, nextBackup, signature }: SignedTakeover) {
  return send<void>(
    rook("start_takeover", [
      address(account),
      u32(slot),
      spendKeyVal(spend),
      bytes(nextBackup),
      bytes(signature),
    ]),
  );
}

export interface TwoKeyOrder {
  account: string;
  /** The card that signs. It is used up, so `next` must replace it. */
  slot: number;
  action: Action;
  next: Keys;
}

export interface SignedTwoKeyOrder extends TwoKeyOrder {
  spendSignature: Uint8Array;
  backupSignature: Uint8Array;
}

/** Signs with both keys. As with a takeover, this uses up the backup. */
export function signTwoKeys(
  backup: OtsKey,
  key: SpendingKey,
  order: TwoKeyOrder,
): SignedTwoKeyOrder {
  const digest = orderDigest(order.account, { type: "TwoKeys", ...order });
  return {
    ...order,
    spendSignature: key.sign(digest),
    backupSignature: otsSign(backup, digest),
  };
}

/** Carries out a two-key order, and beats any pending takeover. */
export const sendTwoKeys = (order: SignedTwoKeyOrder) =>
  send<void>(
    rook("two_keys", [
      address(order.account),
      actionVal(order.action),
      keysVal(order.next),
      u32(order.slot),
      bytes(order.spendSignature),
      bytes(order.backupSignature),
    ]),
  );

/** Which slot a backup is in, or -1 if the account no longer uses it. */
export function slotOf(state: AccountState, backup: OtsKey): number {
  const mine = otsPublicKey(backup).toString();
  return state.keys.backups.findIndex((key) => new Uint8Array(key).toString() === mine);
}

export const finishTakeover = (account: string) =>
  send<void>(rook("finish_takeover", [address(account)]));
