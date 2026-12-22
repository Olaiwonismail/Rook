/**
 * What is printed on a backup card: the account address and the backup's seed,
 * with a checksum so a mistyped card is caught.
 *
 * The code is `seed (32) || checksum (3)` in base32, which is 56 characters. It
 * leaves out I, L, O and U, so it can be read off paper and typed by hand.
 */
import { StrKey } from "@stellar/stellar-sdk/base";
import { concat, equal, sha256, text } from "./bytes";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PREFIX = "ROOK1";

export interface Card {
  account: string;
  seed: Uint8Array;
}

const checksum = ({ account, seed }: Card) =>
  sha256(text("ROOK-CARD"), text(account), seed).subarray(0, 3);

function encode(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  return out;
}

function decode(code: string): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of code) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) throw new Error(`“${char}” is never used on a backup card.`);
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
    value &= (1 << bits) - 1;
  }
  return Uint8Array.from(out);
}

/** The code printed under the QR, in groups of four. */
export function cardCode(card: Card): string[] {
  return encode(concat(card.seed, checksum(card))).match(/.{4}/g)!;
}

/** What the QR holds. */
export const cardQr = (card: Card) =>
  [PREFIX, card.account, cardCode(card).join("")].join(":");

/** Reads a typed code. The account is printed on the card too. */
export function readCardCode(account: string, typed: string): Card {
  const code = typed
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (code.length !== 56) {
    throw new Error(`A card code has 56 characters. This one has ${code.length}.`);
  }
  if (!StrKey.isValidContract(account)) {
    throw new Error("The account address is not complete.");
  }
  const bytes = decode(code);
  const card = { account, seed: bytes.slice(0, 32) };
  if (!equal(bytes.subarray(32), checksum(card))) {
    throw new Error("The code doesn’t match this account. Check it for a typing mistake.");
  }
  return card;
}

export function readCardQr(scanned: string): Card {
  const [prefix, account, code, ...rest] = scanned.trim().split(":");
  if (prefix !== PREFIX || !account || !code || rest.length) {
    throw new Error("That QR code is not a Rook backup card.");
  }
  return readCardCode(account, code);
}
