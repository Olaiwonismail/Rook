/** The spending key: ML-DSA-65, made from a 32-byte seed. */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { concat, sha256 } from "./bytes";

export interface SpendingKey {
  /** What the account stores: SHA-256 of the public key. */
  hash: Uint8Array;
  /** `public key || signature`, as the ML-DSA verifier contract expects. */
  sign(message: Uint8Array): Uint8Array;
}

export function spendingKey(seed: Uint8Array): SpendingKey {
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  return {
    hash: sha256(publicKey),
    sign: (message) => concat(publicKey, ml_dsa65.sign(message, secretKey)),
  };
}
