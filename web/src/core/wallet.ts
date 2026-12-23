/**
 * The accounts this browser can spend from.
 *
 * Each spending key is stored encrypted with a password. Backup seeds are never
 * stored here: they exist only on the printed cards.
 */
import { fromHex, randomSeed, toHex } from "./bytes";
import { RookRefused } from "./chain";
import { otsKey, otsPublicKey } from "./ots";
import * as rook from "./rook";
import { spendingKey, type SpendingKey } from "./spending";
import { lock, unlock, type Locked } from "./vault";

const STORAGE = "rook-wallets-v2";

export interface Wallet {
  account: string;
  /** SHA-256 of the spending key's public half, in hex. */
  keyHash: string;
  lockedSeed: Locked;
  /** Present until the account exists, so creating it can be retried. */
  pending?: {
    backups: [string, string];
    dailyLimit: string;
    queueDelay: number;
    takeoverDelay: number;
    salt: string;
  };
}

interface Stored {
  current: string | null;
  wallets: Record<string, Wallet>;
}

const load = (): Stored =>
  JSON.parse(localStorage.getItem(STORAGE) ?? "null") ?? { current: null, wallets: {} };
const store = (stored: Stored) => localStorage.setItem(STORAGE, JSON.stringify(stored));

export function currentWallet(): Wallet | null {
  const { current, wallets } = load();
  return (current && wallets[current]) || null;
}

export const allAccounts = () => Object.keys(load().wallets);

/** Opens another account on this device, or none, to start a new one. */
export const switchTo = (account: string | null) => store({ ...load(), current: account });

/** Saves a wallet and opens it, replacing any older key for the same account. */
export function saveWallet(wallet: Wallet) {
  const { wallets } = load();
  store({ current: wallet.account, wallets: { ...wallets, [wallet.account]: wallet } });
}

/** Removes a wallet whose key no longer controls its account. */
export function forgetWallet(account: string) {
  const { wallets } = load();
  delete wallets[account];
  store({ current: null, wallets });
}

const label = (account: string) => `spending key of ${account}`;

export async function lockSpendingKey(
  account: string,
  seed: Uint8Array<ArrayBuffer>,
  password: string,
): Promise<Wallet> {
  return {
    account,
    keyHash: toHex(spendingKey(seed).hash),
    lockedSeed: await lock(password, seed, label(account)),
  };
}

/** Throws `WrongPassword` if it is not the right one. */
export async function unlockSpendingKey(wallet: Wallet, password: string): Promise<SpendingKey> {
  return spendingKey(await unlock(password, wallet.lockedSeed, label(wallet.account)));
}

export interface Choices {
  dailyLimit: bigint;
  queueDelay: number;
  takeoverDelay: number;
  password: string;
}

/** A wallet that isn't created yet, and the two seeds to print. */
export interface Draft {
  wallet: Wallet;
  key: SpendingKey;
  backupSeeds: [Uint8Array, Uint8Array];
}

/** Makes all three keys and works out the address, so the cards can show it. */
export async function draftWallet({ password, ...rules }: Choices): Promise<Draft> {
  const spendSeed = randomSeed();
  const backupSeeds: [Uint8Array, Uint8Array] = [randomSeed(), randomSeed()];
  const key = spendingKey(spendSeed);
  const setup: rook.Setup = {
    spendKeyHash: key.hash,
    backups: [otsPublicKey(otsKey(backupSeeds[0])), otsPublicKey(otsKey(backupSeeds[1]))],
    ...rules,
    salt: randomSeed(),
  };
  const account = await rook.addressFor(setup);
  return {
    backupSeeds,
    key,
    wallet: {
      ...(await lockSpendingKey(account, spendSeed, password)),
      pending: {
        backups: [toHex(setup.backups[0]), toHex(setup.backups[1])],
        dailyLimit: rules.dailyLimit.toString(),
        queueDelay: rules.queueDelay,
        takeoverDelay: rules.takeoverDelay,
        salt: toHex(setup.salt),
      },
    },
  };
}

/** Creates the account on chain. Safe to run again after a failure. */
export async function createWallet(wallet: Wallet, onStep: (step: string) => void) {
  const { pending, ...ready } = wallet;
  if (!pending) return;
  onStep("Creating your account");
  const exists = await rook.getState(wallet.account).then(
    () => true,
    (error) => {
      if (error instanceof RookRefused && error.code === 1) return false;
      throw error;
    },
  );
  if (!exists) {
    await rook.createAccount({
      spendKeyHash: fromHex(wallet.keyHash),
      backups: [fromHex(pending.backups[0]), fromHex(pending.backups[1])],
      dailyLimit: BigInt(pending.dailyLimit),
      queueDelay: pending.queueDelay,
      takeoverDelay: pending.takeoverDelay,
      salt: fromHex(pending.salt),
    });
  }
  onStep("Adding 1,000 test dollars");
  await rook.getTestDollars(wallet.account);
  saveWallet(ready);
}
