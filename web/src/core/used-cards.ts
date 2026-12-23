/**
 * Remembers which cards have signed on this device.
 *
 * A second, different signature weakens a card's key. There are two orders a
 * card can sign, a takeover and a renewal, so both ask here first.
 */
const STORAGE = "rook-used-cards-v1";

/** Call right before signing. Throws if the card has signed before. */
export function claimCard(backup: string) {
  const used: string[] = JSON.parse(localStorage.getItem(STORAGE) ?? "[]");
  if (used.includes(backup)) {
    throw new Error(
      "This card has already signed something on this device, and it only works once.",
    );
  }
  localStorage.setItem(STORAGE, JSON.stringify([...used, backup]));
}
