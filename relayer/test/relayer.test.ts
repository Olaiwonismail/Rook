import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Address, Keypair, nativeToScVal, StrKey, xdr } from "@stellar/stellar-sdk/base";
import { readRequest, type Request } from "../src/check.ts";
import { RateLimit } from "../src/limit.ts";
import { relayServer } from "../src/server.ts";
import { Channels } from "../src/submit.ts";

const id = (byte: number) => StrKey.encodeContract(new Uint8Array(32).fill(byte));
const contracts = { rook: id(1), factory: id(2), token: id(3), faucet: id(4) };
const account = id(9);
const thief = id(8);
const person = Keypair.random().publicKey();

const address = (a: string) => new Address(a).toScVal();
const symbol = (s: string) => nativeToScVal(s, { type: "symbol" });
const args = (contract: string, method: string, values: xdr.ScVal[]) =>
  new xdr.InvokeContractArgs({
    contractAddress: new Address(contract).toScAddress(),
    functionName: method,
    args: values,
  });
const call = (contract: string, method: string, ...values: xdr.ScVal[]) =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(args(contract, method, values));

const entry = (credentials: xdr.SorobanCredentials) =>
  new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        args(contracts.token, "transfer", []),
      ),
      subInvocations: [],
    }),
  });
const signedBy = (who: string) =>
  entry(
    xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(who).toScAddress(),
        nonce: 1n,
        signatureExpirationLedger: 1,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
  );
const signedBySource = entry(xdr.SorobanCredentials.sorobanCredentialsSourceAccount());

const body = (func: xdr.HostFunction, ...auth: xdr.SorobanAuthorizationEntry[]) => ({
  func: func.toXdr("base64"),
  auth: auth.map((a) => a.toXdr("base64")),
});
const read = (func: xdr.HostFunction, ...auth: xdr.SorobanAuthorizationEntry[]) =>
  readRequest(contracts, body(func, ...auth));

const payment = call(contracts.token, "transfer", address(account), address(thief));
const queue = call(account, "execute", address(contracts.rook), symbol("queue_payment"));
const freeze = call(contracts.rook, "start_takeover", address(account));

test("Rook calls are allowed", () => {
  assert.equal(read(freeze).urgent, true);
  assert.equal(read(call(contracts.rook, "finish_takeover")).urgent, true);
  assert.equal(read(call(contracts.rook, "two_keys")).urgent, true);
  assert.equal(read(call(contracts.factory, "create")).urgent, false);
  assert.equal(read(call(contracts.faucet, "drip")).urgent, false);
  assert.equal(read(payment, signedBy(account)).urgent, false);
  assert.equal(read(queue, signedBy(account)).urgent, false);
});

test("nothing can use the relayer's own signature", () => {
  assert.throws(() => read(payment, signedBySource), /only pays/);
  assert.throws(() => read(queue, signedBySource), /only pays/);
  assert.throws(() => read(freeze, signedBySource), /only pays/);
  const fromPerson = call(contracts.token, "transfer", address(person), address(thief));
  assert.throws(() => read(fromPerson, signedBy(person)), /only pays/);
  assert.throws(() => read(payment), /only pays/, "a missing signature");
});

test("other calls are refused", () => {
  const refused: [string, xdr.HostFunction][] = [
    ["another token", call(id(7), "transfer", address(account), address(thief))],
    ["another token call", call(contracts.token, "approve", address(account))],
    ["another Rook call", call(contracts.rook, "install", address(account))],
    ["another account call", call(account, "upgrade", address(contracts.rook))],
    [
      "execute on another contract",
      call(account, "execute", address(thief), symbol("queue_payment")),
    ],
    [
      "execute with another call",
      call(account, "execute", address(contracts.rook), symbol("install")),
    ],
    ["an upload", xdr.HostFunction.hostFunctionTypeUploadContractWasm(new Uint8Array(8))],
  ];
  for (const [name, func] of refused) {
    assert.throws(() => read(func, signedBy(account)), /only pays/, name);
    assert.throws(() => read(func), /only pays/, name);
  }
  assert.throws(() => read(payment, signedBy(thief)), /only pays/, "someone else's signature");
  assert.throws(() => read(payment, signedBy(account), signedBy(thief)), /isn’t a Soroban call/);
  for (const junk of [null, 1, {}, { func: "AAAA", auth: [] }, { func: 3, auth: [] }]) {
    assert.throws(() => readRequest(contracts, junk), /isn’t a Soroban call/);
  }
});

test("the last fee account is kept for takeovers", async () => {
  const keys = [Keypair.random(), Keypair.random()];
  const channels = new Channels(keys);
  const paying = await channels.take(false);
  await assert.rejects(channels.take(false, 20), /busy/);
  const freezing = await channels.take(true, 20);
  assert.notEqual(paying, freezing);

  // With both taken, a freeze that came later still goes first.
  const order: string[] = [];
  const later = channels.take(false, 1000).then(() => order.push("payment"));
  const first = channels.take(true, 1000).then((key) => {
    order.push("freeze");
    channels.giveBack(key);
  });
  channels.giveBack(paying);
  await first;
  channels.giveBack(freezing);
  await later;
  assert.deepEqual(order, ["freeze", "payment"]);
});

test("the rate limit forgets old requests", () => {
  const limit = new RateLimit(2, 1000);
  assert.deepEqual(
    [0, 1, 2].map((now) => limit.allow("a", now)),
    [true, true, false],
  );
  assert.equal(limit.allow("b", 2), true);
  assert.equal(limit.allow("a", 1001), true);
});

const relayed: Request[] = [];
const server = relayServer({
  contracts,
  perMinute: 2,
  submit: async (request) => {
    relayed.push(request);
    return "abc";
  },
});
let url = "";
before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const post = (data: string) => fetch(`${url}/relay`, { method: "POST", body: data });

test("over HTTP: relays, and limits payments apart from takeovers", async () => {
  const pay = JSON.stringify(body(payment, signedBy(account)));
  const first = await post(pay);
  assert.deepEqual([first.status, await first.json()], [200, { hash: "abc" }]);
  assert.equal(first.headers.get("access-control-allow-origin"), "*");
  assert.equal((await post(pay)).status, 200);
  assert.equal((await post(pay)).status, 429);
  assert.equal((await post(JSON.stringify(body(freeze)))).status, 200, "a freeze still works");
  assert.equal(relayed.length, 3);

  assert.equal((await post("not json")).status, 400);
  assert.equal((await post("x".repeat(40_000))).status, 413);
  assert.equal((await fetch(`${url}/relay`)).status, 404);
  assert.equal((await fetch(`${url}/health`)).status, 200);
  assert.equal(relayed.length, 3);
});
