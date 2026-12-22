import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";

export function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export const sha256 = (...parts: Uint8Array[]) => nobleSha256(concat(...parts));
export const text = (s: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(s);
export const toHex = (b: Uint8Array) =>
  Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
export const equal = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
export const randomSeed = () => crypto.getRandomValues(new Uint8Array(32));
