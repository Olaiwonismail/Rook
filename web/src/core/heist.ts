/**
 * The public demo: a throwaway account whose spending key is given away.
 *
 * The visitor plays both sides, so this tab holds all three keys. They are made
 * here for each visitor, and are worth nothing outside the test network.
 */
import { StrKey } from "@stellar/stellar-sdk/base";
import { equal, fromHex, randomSeed, toHex } from "./bytes";
import type { Card } from "./card";
import { RookRefused } from "./chain";
import { contracts, UNIT } from "./config";
import { mlDsa } from "./orders";
import { otsKey, otsPublicKey } from "./ots";
import * as rook from "./rook";
import { spendingKey } from "./spending";

export const DAILY_LIMIT = 100n * UNIT;
/** Long enough to look around. The wallet suggests 2 days. */
export const QUEUE_DELAY = 10 * 60;
export const TAKEOVER_DELAY = 60;

const STORAGE = "rook-heist-v1";

/** Every value but the addresses is a 32-byte seed in hex. */
export interface Heist {
  account: string;
  /** Where the visitor's loot goes. */
  loot: string;
  stolenSeed: string;
  cardSeeds: [string, string];
  newSpendSeed: string;
  newCardSeed: string;
}

/** Lasts until the tab closes, so a reload doesn't lose the game. */
export const savedHeist = (): Heist | null => JSON.parse(sessionStorage.getItem(STORAGE) ?? "null");
export const endHeist = () => sessionStorage.removeItem(STORAGE);

const spendOf = (seed: string) => spendingKey(fromHex(seed));
const backupOf = (seed: string) => otsKey(fromHex(seed));

export async function openHeist(onStep: (step: string) => void): Promise<Heist> {
  const seed = () => toHex(randomSeed());
  const keys = {
    stolenSeed: seed(),
    cardSeeds: [seed(), seed()] as [string, string],
    newSpendSeed: seed(),
    newCardSeed: seed(),
  };
  onStep("Creating an account on Stellar’s test network");
  const account = await rook.createAccount({
    spendKeyHash: spendOf(keys.stolenSeed).hash,
    backups: [otsPublicKey(backupOf(keys.cardSeeds[0])), otsPublicKey(backupOf(keys.cardSeeds[1]))],
    dailyLimit: DAILY_LIMIT,
    queueDelay: QUEUE_DELAY,
    takeoverDelay: TAKEOVER_DELAY,
    salt: randomSeed(),
  });
  onStep("Putting 1,000 test dollars in it");
  await rook.getTestDollars(account);
  const heist: Heist = { account, loot: StrKey.encodeContract(randomSeed()), ...keys };
  sessionStorage.setItem(STORAGE, JSON.stringify(heist));
  return heist;
}

export interface Scene {
  state: rook.AccountState;
  balance: bigint;
  taken: bigint;
  /** What the stolen key can still take at once today. */
  left: bigint;
  /** True once a new key has replaced the stolen one. */
  recovered: boolean;
}

export async function lookAt(heist: Heist): Promise<Scene> {
  const [state, spent, balance, taken] = await Promise.all([
    rook.getState(heist.account),
    rook.getSpent(heist.account),
    rook.getBalance(heist.account),
    rook.getBalance(heist.loot),
  ]);
  const daily = state.limits[contracts.token]?.daily ?? 0n;
  const recovered = !equal(new Uint8Array(state.keys.spend.key), spendOf(heist.stolenSeed).hash);
  return { state, balance, taken, left: daily > spent ? daily - spent : 0n, recovered };
}

// What the thief can try. Each one really goes to the network.

export const takeNow = (h: Heist, amount: bigint) =>
  rook.pay(h.account, spendOf(h.stolenSeed), h.loot, amount);

export const queueIt = (h: Heist, amount: bigint) =>
  rook.queuePayment(h.account, spendOf(h.stolenSeed), h.loot, amount);

export const collect = (h: Heist, payment: rook.Payment) => rook.sendQueued(h.account, payment);

/**
 * A two-key order from someone with one key. The stolen key signs properly, and
 * a made-up card stands in for the backup they don't have.
 */
export function orderAlone(
  h: Heist,
  { state }: Scene,
  goal: "raise the limit" | "stop the takeover",
) {
  const madeUp = () => otsKey(randomSeed());
  const stolen = spendOf(h.stolenSeed);
  return rook.sendTwoKeys(
    rook.signTwoKeys(madeUp(), stolen, {
      account: h.account,
      slot: state.status[0] === "Frozen" ? 1 - state.status[1].slot : 0,
      action:
        goal === "raise the limit"
          ? { type: "SetLimit", token: contracts.token, daily: 1_000_000n * UNIT }
          : { type: "Rotate" },
      next: {
        spend: mlDsa(stolen.hash),
        backups: [otsPublicKey(madeUp()), otsPublicKey(madeUp())],
      },
    }),
  );
}

// What the owner does.

/** Card A, as printed. It also works on the real panic page. */
export const ownersCard = (h: Heist): Card => ({
  account: h.account,
  seed: fromHex(h.cardSeeds[0]),
});

/** The new keys were chosen up front, so this always signs the same message. */
export const freeze = (h: Heist) =>
  rook.startTakeover(
    rook.signTakeover(backupOf(h.cardSeeds[0]), {
      account: h.account,
      slot: 0,
      spend: mlDsa(spendOf(h.newSpendSeed).hash),
      nextBackup: otsPublicKey(backupOf(h.newCardSeed)),
    }),
  );

/** Finishes the takeover, unless someone else just did. */
export const finish = (h: Heist) =>
  rook.finishTakeover(h.account).catch((error) => {
    if (!(error instanceof RookRefused && error.code === 5)) throw error;
  });
