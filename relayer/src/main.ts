/** Starts the relayer on testnet. See the README for its settings. */
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { rpc } from "@stellar/stellar-sdk";
import { relayServer } from "./server.ts";
import { channelKeys, Channels, submitter } from "./submit.ts";

const PASSPHRASE = "Test SDF Network ; September 2015";
const PORT = Number(process.env.PORT ?? 8787);
const CHANNELS = Number(process.env.RELAYER_CHANNELS ?? 5);

const ids = Object.fromEntries(
  readFileSync(new URL("../../deployments/testnet.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.includes("="))
    .map((line) => line.split("=", 2)),
);

let secret = process.env.RELAYER_SECRET;
if (!secret) {
  secret = randomBytes(32).toString("hex");
  appendFileSync(new URL("../.env", import.meta.url), `RELAYER_SECRET=${secret}\n`);
  console.log("Made a new fee secret and saved it in relayer/.env");
}

const server = new rpc.Server(process.env.RPC_URL ?? "https://soroban-testnet.stellar.org");
const keys = channelKeys(secret, CHANNELS);
await Promise.all(
  keys.map((key) =>
    server.getAccount(key.publicKey()).catch(() => server.fundAddress(key.publicKey())),
  ),
);

relayServer({
  contracts: { rook: ids.ROOK, factory: ids.FACTORY, token: ids.TOKEN, faucet: ids.FAUCET },
  submit: submitter(server, PASSPHRASE, new Channels(keys)),
  trustProxy: process.env.TRUST_PROXY === "1",
}).listen(PORT, () => console.log(`Relayer ready on http://localhost:${PORT}`));
