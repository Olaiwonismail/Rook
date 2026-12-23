import { UNIT } from "./config";

/** Reads an amount such as "1,250.5". Returns null if it isn't one. */
export function parseAmount(typed: string): bigint | null {
  const match = typed.replace(/[,\s]/g, "").match(/^(\d{1,15})?(?:\.(\d{0,7}))?$/);
  if (!match || (!match[1] && !match[2])) return null;
  return BigInt(match[1] ?? "0") * UNIT + BigInt((match[2] ?? "").padEnd(7, "0"));
}

/** Writes an amount with cents, or more places if it has them. */
export function formatAmount(amount: bigint): string {
  const whole = (amount / UNIT).toLocaleString("en-US");
  const fraction = (amount % UNIT)
    .toString()
    .padStart(7, "0")
    .replace(/0{1,5}$/, "");
  return `${whole}.${fraction}`;
}
