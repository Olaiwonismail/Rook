/** The TypeScript signers against the Rust ones, which the contracts accept. */
import { Address, StrKey } from "@stellar/stellar-sdk/base";
import { expect, test } from "vitest";
import { fromHex, toHex } from "../src/core/bytes";
import { cardCode, cardQr, readCardCode, readCardQr } from "../src/core/card";
import { formatAmount, parseAmount } from "../src/core/money";
import { orderDigest, type Keys, type Order } from "../src/core/orders";
import { otsKey, otsPublicKey, otsSign } from "../src/core/ots";
import { spendingKey } from "../src/core/spending";
import fixture from "./fixture.json";

const message = fromHex(fixture.message);
const contract = (byte: number) => StrKey.encodeContract(new Uint8Array(32).fill(byte));
const key = (byte: number) => new Uint8Array(32).fill(byte);

test("one-time signature matches Rust", () => {
  const ots = { id: fromHex(fixture.otsId), secret: fromHex(fixture.otsSecret) };
  const c = fromHex(fixture.otsSignature).slice(20, 52);
  expect(toHex(otsPublicKey(ots))).toBe(fixture.otsPublic);
  expect(toHex(otsSign(ots, message, c))).toBe(fixture.otsSignature);
});

test("signing the same message twice gives the same bytes", () => {
  const ots = otsKey(key(9));
  expect(otsSign(ots, message)).toEqual(otsSign(ots, message));
});

test("ML-DSA key and signature match Rust", () => {
  const spend = spendingKey(fromHex(fixture.mlDsaSeed));
  expect(toHex(spend.hash)).toBe(fixture.mlDsaHash);
  const signature = spend.sign(message);
  expect(signature.length).toBe(1952 + 3309);
  // Signatures are randomized, so compare only the public key in front.
  expect(toHex(signature.slice(0, 1952))).toBe(fixture.mlDsaSignature.slice(0, 1952 * 2));
});

test("order digests match the contract's", () => {
  const spend = { verifier: contract(3), key: key(4) };
  const next: Keys = { spend, backups: [key(5), key(6)] };
  const digest = (order: Order) => toHex(orderDigest(contract(2), order, contract(1)));
  expect(digest({ type: "Takeover", spend, nextBackup: key(5) })).toBe(fixture.takeover);
  expect(digest({ type: "TwoKeys", action: { type: "Rotate" }, next })).toBe(fixture.rotate);
  expect(
    digest({
      type: "TwoKeys",
      action: { type: "SetLimit", token: contract(7), daily: 1n << 70n },
      next,
    }),
  ).toBe(fixture.setLimit);
  expect(
    digest({ type: "TwoKeys", action: { type: "SetDelays", queue: 60, takeover: 3600 }, next }),
  ).toBe(fixture.setDelays);
});

test("a card survives printing, scanning and typing", () => {
  const card = { account: contract(2), seed: crypto.getRandomValues(new Uint8Array(32)) };
  const code = cardCode(card);
  expect(code).toHaveLength(14);
  expect(readCardQr(cardQr(card))).toEqual(card);
  expect(readCardCode(card.account, ` ${code.join(" ").toLowerCase()} `)).toEqual(card);
  expect(readCardCode(card.account, code.join("-").replace(/0/g, "O").replace(/1/g, "l"))).toEqual(
    card,
  );
  expect(Address.fromString(card.account).toString()).toBe(card.account);
});

test("a mistyped card is caught", () => {
  const card = { account: contract(2), seed: key(8) };
  const code = cardCode(card).join("");
  for (let i = 0; i < code.length; i++) {
    const wrong = code.slice(0, i) + (code[i] === "7" ? "8" : "7") + code.slice(i + 1);
    expect(() => readCardCode(card.account, wrong)).toThrow();
  }
  expect(() => readCardCode(card.account, code.slice(1))).toThrow("56 characters");
  expect(() => readCardCode(contract(3), code)).toThrow("doesn’t match");
  expect(() => readCardQr("https://example.com")).toThrow("not a Rook");
});

test("amounts are read and written exactly", () => {
  expect(parseAmount("1,250.5")).toBe(12_505_000_000n);
  expect(parseAmount("0.0000001")).toBe(1n);
  expect(parseAmount(".5")).toBe(5_000_000n);
  for (const bad of ["", ".", "-1", "1e3", "1.00000001", "abc", "1.2.3"]) {
    expect(parseAmount(bad), bad).toBeNull();
  }
  expect(formatAmount(12_505_000_000n)).toBe("1,250.50");
  expect(formatAmount(1n)).toBe("0.0000001");
  expect(formatAmount(0n)).toBe("0.00");
  expect(formatAmount(10_012_300_000n)).toBe("1,001.23");
});
