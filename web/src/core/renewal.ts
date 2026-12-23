/**
 * Replacing both backup cards, signed by the spending key and one card.
 *
 * This is also how an owner stops a thief who used a stolen card: a two-key
 * order beats a pending takeover. As with a takeover, the signed order is saved
 * before it is sent, and only that copy is ever sent again.
 */
import { concat, fromHex, randomSeed, toHex } from "./bytes";
import type { Card } from "./card";
import { mlDsa } from "./orders";
import { otsKey, otsPublicKey } from "./ots";
import * as rook from "./rook";
import type { SpendingKey } from "./spending";
import { claimCard } from "./used-cards";
import { deviceKey, seal, unseal, type Sealed } from "./vault";

const STORAGE = "rook-renewals-v1";

export interface SavedRenewal {
  account: string;
  slot: number;
  /** The used card's public key, in hex. */
  backup: string;
  spendHash: string;
  /** Public keys of the new cards A and B. */
  nextBackups: [string, string];
  spendSignature: string;
  backupSignature: string;
  /** Both new cards' seeds, encrypted with this browser's own key. */
  seeds: Sealed;
}

/** One for each account. */
type All = Record<string, SavedRenewal>;
const load = (): All => JSON.parse(localStorage.getItem(STORAGE) ?? "{}");

export const savedRenewal = (account: string) => load()[account] ?? null;

/** Call once the new cards are printed, or the order can no longer work. */
export function dropRenewal(account: string) {
  const all = load();
  delete all[account];
  localStorage.setItem(STORAGE, JSON.stringify(all));
}

const label = (backup: string) => `renewal with ${backup}`;

/** Makes two new cards and signs, or returns what was already signed. */
export async function prepareRenewal(
  card: Card,
  slot: number,
  key: SpendingKey,
): Promise<SavedRenewal> {
  const used = otsKey(card.seed);
  const backup = toHex(otsPublicKey(used));
  const seeds = concat(randomSeed(), randomSeed());
  const sealed = await seal(await deviceKey(), seeds, label(backup));

  // From here to the end nothing waits, so two clicks can't sign two messages.
  const existing = savedRenewal(card.account);
  if (existing) return existing;
  claimCard(backup);
  const nextBackups: [Uint8Array, Uint8Array] = [
    otsPublicKey(otsKey(seeds.slice(0, 32))),
    otsPublicKey(otsKey(seeds.slice(32))),
  ];
  const order = rook.signTwoKeys(used, key, {
    account: card.account,
    slot,
    action: { type: "Rotate" },
    next: { spend: mlDsa(key.hash), backups: nextBackups },
  });
  const renewal: SavedRenewal = {
    account: card.account,
    slot,
    backup,
    spendHash: toHex(key.hash),
    nextBackups: [toHex(nextBackups[0]), toHex(nextBackups[1])],
    spendSignature: toHex(order.spendSignature),
    backupSignature: toHex(order.backupSignature),
    seeds: sealed,
  };
  localStorage.setItem(STORAGE, JSON.stringify({ ...load(), [card.account]: renewal }));
  return renewal;
}

export const sendRenewal = (r: SavedRenewal) =>
  rook.sendTwoKeys({
    account: r.account,
    slot: r.slot,
    action: { type: "Rotate" },
    next: {
      spend: mlDsa(fromHex(r.spendHash)),
      backups: [fromHex(r.nextBackups[0]), fromHex(r.nextBackups[1])],
    },
    spendSignature: fromHex(r.spendSignature),
    backupSignature: fromHex(r.backupSignature),
  });

export async function newCardSeeds(r: SavedRenewal): Promise<[Uint8Array, Uint8Array]> {
  try {
    const seeds = await unseal(await deviceKey(), r.seeds, label(r.backup));
    return [seeds.slice(0, 32), seeds.slice(32)];
  } catch (cause) {
    throw new Error("This browser no longer has the new cards.", { cause });
  }
}

export type RenewalProgress = "not sent" | "done" | "too late";

/** Compares a saved renewal with what the account says now. */
export function renewalProgress(r: SavedRenewal, state: rook.AccountState): RenewalProgress {
  const backups = state.keys.backups.map((key) => toHex(new Uint8Array(key)));
  if (backups.some((key) => r.nextBackups.includes(key))) return "done";
  const sameKey = toHex(new Uint8Array(state.keys.spend.key)) === r.spendHash;
  return sameKey && backups[r.slot] === r.backup ? "not sent" : "too late";
}
