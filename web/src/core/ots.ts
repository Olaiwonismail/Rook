/**
 * Backup keys: LM-OTS signatures, LMOTS_SHA256_N32_W4 from RFC 8554.
 *
 * A backup may sign ONE message, ever. Signing here is deterministic, so
 * signing the same message again gives the same bytes and is harmless. Signing
 * a second, different message weakens the key.
 */
import { concat, sha256, text } from "./bytes";

const CHAINS = 67;
const CHAIN_END = 15;
const D_PBLC = Uint8Array.of(0x80, 0x80);
const D_MESG = Uint8Array.of(0x81, 0x81);

export interface OtsKey {
  /** `I || q`, 20 bytes. Public. */
  id: Uint8Array;
  /** The secret every chain starts from. */
  secret: Uint8Array;
}

export function otsKey(seed: Uint8Array): OtsKey {
  const id = new Uint8Array(20);
  id.set(sha256(text("ROOK-OTS-ID"), seed).subarray(0, 16));
  return { id, secret: sha256(text("ROOK-OTS-SECRET"), seed) };
}

/** Runs chain `i` from its secret start up to `steps`. */
function chain(key: OtsKey, i: number, steps: number): Uint8Array {
  const index = Uint8Array.of(i >> 8, i & 0xff);
  let value = sha256(key.id, index, Uint8Array.of(0xff), key.secret);
  for (let j = 0; j < steps; j++) {
    value = sha256(key.id, index, Uint8Array.of(j), value);
  }
  return value;
}

export function otsPublicKey(key: OtsKey): Uint8Array {
  const ends = Array.from({ length: CHAINS }, (_, i) => chain(key, i, CHAIN_END));
  return sha256(key.id, D_PBLC, ...ends);
}

/** `I || q || C || y[0..67]`, as the one-time verifier contract expects. */
export function otsSign(
  key: OtsKey,
  message: Uint8Array,
  c = sha256(text("ROOK-OTS-C"), key.secret, message),
): Uint8Array {
  const q = sha256(key.id, D_MESG, c, message);
  const digits = Array.from(q).flatMap((byte) => [byte >> 4, byte & 15]);
  const checksum = digits.reduce((sum, digit) => sum + CHAIN_END - digit, 0);
  digits.push((checksum >> 8) & 15, (checksum >> 4) & 15, checksum & 15);
  return concat(key.id, c, ...digits.map((digit, i) => chain(key, i, digit)));
}
