/**
 * A takeover this device started, kept until its new key is in charge.
 *
 * A backup may sign one message ever, so the signed order is saved before it is
 * sent. Trying again always resends that same copy.
 */
import { concat, equal, fromHex, randomSeed, toHex } from "./bytes";
import type { Card } from "./card";
import { mlDsa } from "./orders";
import { otsKey, otsPublicKey } from "./ots";
import * as rook from "./rook";
import { spendingKey } from "./spending";
import { claimCard } from "./used-cards";
import { deviceKey, seal, unseal, type Sealed } from "./vault";
import { lockSpendingKey, saveWallet, type Wallet } from "./wallet";

const STORAGE = "rook-takeovers-v1";

export interface SavedTakeover {
  account: string;
  slot: number;
  /** The used card's public key, in hex. */
  backup: string;
  spendHash: string;
  nextBackup: string;
  signature: string;
  /**
   * The new spending seed and the new card's seed, encrypted with this
   * browser's own key. Removed once there is a password and a printed card.
   */
  seeds: Sealed | null;
  /** The new key under its password, once one is chosen. */
  wallet: Wallet | null;
  cardSaved: boolean;
}

type All = Record<string, SavedTakeover>;
const load = (): All => JSON.parse(localStorage.getItem(STORAGE) ?? "{}");

function save(takeover: SavedTakeover): SavedTakeover {
  localStorage.setItem(STORAGE, JSON.stringify({ ...load(), [takeover.backup]: takeover }));
  return takeover;
}

export function dropTakeover({ backup }: SavedTakeover) {
  const all = load();
  delete all[backup];
  localStorage.setItem(STORAGE, JSON.stringify(all));
}

export const savedTakeovers = () => Object.values(load());

const label = (backup: string) => `takeover with ${backup}`;

/** Makes the new keys and signs, or returns what this card already signed. */
export async function prepareTakeover(card: Card, slot: number): Promise<SavedTakeover> {
  const key = otsKey(card.seed);
  const backup = toHex(otsPublicKey(key));
  const seeds = concat(randomSeed(), randomSeed());
  const sealed = await seal(await deviceKey(), seeds, label(backup));

  // From here to `save` nothing waits, so two clicks can't sign two messages.
  const existing = load()[backup];
  if (existing) return existing;
  claimCard(backup);
  const order = {
    account: card.account,
    slot,
    spend: mlDsa(spendingKey(seeds.slice(0, 32)).hash),
    nextBackup: otsPublicKey(otsKey(seeds.slice(32))),
  };
  const { signature } = rook.signTakeover(key, order);
  return save({
    account: card.account,
    slot,
    backup,
    spendHash: toHex(order.spend.key),
    nextBackup: toHex(order.nextBackup),
    signature: toHex(signature),
    seeds: sealed,
    wallet: null,
    cardSaved: false,
  });
}

export const sendTakeover = (t: SavedTakeover) =>
  rook.startTakeover({
    account: t.account,
    slot: t.slot,
    spend: mlDsa(fromHex(t.spendHash)),
    nextBackup: fromHex(t.nextBackup),
    signature: fromHex(t.signature),
  });

async function openSeeds(t: SavedTakeover) {
  try {
    const seeds = await unseal(await deviceKey(), t.seeds!, label(t.backup));
    return { spend: seeds.slice(0, 32), next: seeds.slice(32) };
  } catch (cause) {
    throw new Error(
      "This browser no longer has the new key. Once the wait ends, use your other card to take over again.",
      { cause },
    );
  }
}

export const newCardSeed = async (t: SavedTakeover) => (await openSeeds(t)).next;

const tidy = (t: SavedTakeover) => save(t.wallet && t.cardSaved ? { ...t, seeds: null } : t);

export async function choosePassword(t: SavedTakeover, password: string) {
  const { spend } = await openSeeds(t);
  const wallet = await lockSpendingKey(t.account, spend, password);
  return tidy({ ...t, wallet });
}

export const confirmCard = (t: SavedTakeover) => tidy({ ...t, cardSaved: true });

/** Puts the new key in this device's wallet, in place of any older one. */
export function moveToWallet(t: SavedTakeover) {
  if (!t.wallet || !t.cardSaved) return;
  saveWallet(t.wallet);
  dropTakeover(t);
}

export type Progress = "not sent" | "waiting" | "in charge" | "another" | "stopped";

/** Compares a saved takeover with what the account says now. */
export function progressOf(t: SavedTakeover, state: rook.AccountState): Progress {
  const isOurs = (key: Uint8Array) => equal(new Uint8Array(key), fromHex(t.spendHash));
  if (isOurs(state.keys.spend.key)) return "in charge";
  if (state.status[0] === "Frozen") {
    return isOurs(state.status[1].spend.key) ? "waiting" : "another";
  }
  const cardStillWorks = state.keys.backups.some((key) => toHex(new Uint8Array(key)) === t.backup);
  return cardStillWorks ? "not sent" : "stopped";
}
