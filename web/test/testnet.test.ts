/**
 * The wallet's own code against testnet: every way money can leave an account.
 * The two tests run at the same time and use 1-minute delays.
 */
import { Keypair } from "@stellar/stellar-sdk/base";
import { describe, expect, test } from "vitest";
import { equal, randomSeed } from "../src/core/bytes";
import { server } from "../src/core/chain";
import { contracts, UNIT } from "../src/core/config";
import { mlDsa } from "../src/core/orders";
import { otsKey, otsPublicKey } from "../src/core/ots";
import * as rook from "../src/core/rook";
import { spendingKey } from "../src/core/spending";

const usd = (n: number) => BigInt(n) * UNIT;
const shop = contracts.factory;
const REFUSED_OVER_LIMIT = { code: 9 };
const REFUSED_FROZEN = { code: 4 };

/** Waits for a moment on the ledger's clock, which runs a few seconds behind. */
const until = (seconds: bigint) =>
  new Promise((done) => setTimeout(done, Math.max(0, Number(seconds) * 1000 - Date.now()) + 8000));

async function newAccount() {
  const payer = Keypair.random();
  await server.fundAddress(payer.publicKey());
  const key = spendingKey(randomSeed());
  const backups = [otsKey(randomSeed()), otsKey(randomSeed())] as const;
  const setup: rook.Setup = {
    spendKeyHash: key.hash,
    backups: [otsPublicKey(backups[0]), otsPublicKey(backups[1])],
    dailyLimit: usd(100),
    queueDelay: 60,
    takeoverDelay: 60,
    salt: randomSeed(),
  };
  const predicted = await rook.addressFor(setup);
  const account = await rook.createAccount(payer, setup);
  expect(account).toBe(predicted);
  await rook.getTestDollars(payer, account);
  expect(await rook.getBalance(account)).toBe(usd(1000));
  return { payer, key, backups, account };
}

describe.concurrent("on testnet", () => {
  test("paying, queueing and cancelling", async () => {
    const { payer, key, account } = await newAccount();
    await rook.pay(payer, account, key, shop, usd(60));
    await expect(rook.pay(payer, account, key, shop, usd(41))).rejects.toMatchObject(
      REFUSED_OVER_LIMIT,
    );
    const stranger = spendingKey(randomSeed());
    await expect(rook.pay(payer, account, stranger, shop, usd(1))).rejects.toThrow();
    expect(await rook.getSpent(account)).toBe(usd(60));

    await rook.queuePayment(payer, account, key, shop, usd(300));
    await rook.queuePayment(payer, account, key, shop, usd(500));
    const { queue } = await rook.getState(account);
    expect(queue.map((p) => p.amount)).toEqual([usd(300), usd(500)]);
    await expect(rook.sendQueued(payer, account, queue[1]!)).rejects.toMatchObject(
      REFUSED_OVER_LIMIT,
    );
    await rook.cancelPayment(payer, account, key, queue[1]!.id);

    await until(queue[0]!.ready_at);
    await rook.sendQueued(payer, account, queue[0]!);
    expect(await rook.getBalance(account)).toBe(usd(640));
    expect((await rook.getState(account)).queue).toEqual([]);
  });

  test("taking the account back from a thief", async () => {
    const { payer, key: stolen, backups, account } = await newAccount();
    await rook.queuePayment(payer, account, stolen, shop, usd(1000));
    let state = await rook.getState(account);
    expect(rook.slotOf(state, backups[1])).toBe(1);
    expect(rook.slotOf(state, otsKey(randomSeed()))).toBe(-1);

    const fresh = spendingKey(randomSeed());
    const next = otsPublicKey(otsKey(randomSeed()));
    await rook.startTakeover(payer, account, 1, backups[1], mlDsa(fresh.hash), next);
    state = await rook.getState(account);
    if (state.status[0] !== "Frozen") throw new Error("the account should be frozen");
    expect(state.queue).toEqual([]);
    await expect(rook.pay(payer, account, stolen, shop, usd(1))).rejects.toMatchObject(
      REFUSED_FROZEN,
    );

    await until(state.status[1].ready_at);
    await rook.finishTakeover(payer, account);
    await expect(rook.pay(payer, account, stolen, shop, usd(1))).rejects.toThrow();
    await rook.pay(payer, account, fresh, shop, usd(1));
    await rook.cancelPayment(payer, account, fresh, 0).then(
      () => expect.unreachable("the queue was dropped"),
      (error) => expect(error).toMatchObject({ code: 17 }),
    );
    expect(await rook.getBalance(account)).toBe(usd(999));
    state = await rook.getState(account);
    expect(equal(new Uint8Array(state.keys.spend.key), fresh.hash)).toBe(true);
  });
});
