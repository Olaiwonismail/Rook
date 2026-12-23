import { expect, test } from "vitest";
import { fromHex, randomSeed, toHex } from "../src/core/bytes";
import { spendingKey } from "../src/core/spending";
import { lockSpendingKey, unlockSpendingKey } from "../src/core/wallet";
import { lock, unlock, WrongPassword } from "../src/core/vault";

test("a locked key opens only with its password, for its own account", async () => {
  const seed = randomSeed();
  const locked = await lock("correct horse", seed, "account one");
  expect(await unlock("correct horse", locked, "account one")).toEqual(seed);
  await expect(unlock("correct horsf", locked, "account one")).rejects.toThrow(WrongPassword);
  await expect(unlock("correct horse", locked, "account two")).rejects.toThrow(WrongPassword);

  const changed = fromHex(locked.data);
  changed[0]! ^= 1;
  await expect(
    unlock("correct horse", { ...locked, data: toHex(changed) }, "account one"),
  ).rejects.toThrow(WrongPassword);
});

test("a stored wallet holds no readable key", async () => {
  const seed = randomSeed();
  const wallet = await lockSpendingKey("CABC", seed, "correct horse");
  expect(JSON.stringify(wallet)).not.toContain(toHex(seed));
  expect((await unlockSpendingKey(wallet, "correct horse")).hash).toEqual(spendingKey(seed).hash);
});

test("locking the same key twice gives different bytes", async () => {
  const seed = randomSeed();
  const [a, b] = await Promise.all([
    lock("same password", seed, "x"),
    lock("same password", seed, "x"),
  ]);
  expect(a.salt).not.toBe(b.salt);
  expect(a.data).not.toBe(b.data);
});
