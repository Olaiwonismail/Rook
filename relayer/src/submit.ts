/** Wraps an allowed call in a transaction, pays for it and sends it. */
import { createHash } from "node:crypto";
import { rpc } from "@stellar/stellar-sdk";
import { Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk/base";
import { Refused, type Request } from "./check.ts";

/** What to bid for a place in the ledger, in stroops. The network charges less when it is quiet. */
const BID = 100_000;
/** The most one transaction may cost, in stroops: 5 XLM. */
const MAX_FEE = 50_000_000n;
const WAIT_FOR_CHANNEL_MS = 20_000;

/**
 * Fee accounts. Each sends one transaction at a time, because a transaction
 * must carry its account's next number. The last free one is kept for freezing
 * and takeovers, so a flood of payments can't hold those up.
 */
export class Channels {
  #free: Keypair[];
  #waiting: { urgent: boolean; give: (key: Keypair) => void }[] = [];

  constructor(keys: Keypair[]) {
    this.#free = [...keys];
  }

  take(urgent: boolean, waitMs = WAIT_FOR_CHANNEL_MS): Promise<Keypair> {
    if (this.#free.length > (urgent ? 0 : 1)) return Promise.resolve(this.#free.pop()!);
    return new Promise((resolve, reject) => {
      const waiter = {
        urgent,
        give: (key: Keypair) => {
          clearTimeout(timer);
          resolve(key);
        },
      };
      const timer = setTimeout(() => {
        this.#waiting.splice(this.#waiting.indexOf(waiter), 1);
        reject(new Refused(503, "The relayer is busy. Try again in a moment."));
      }, waitMs);
      this.#waiting.push(waiter);
    });
  }

  giveBack(key: Keypair) {
    this.#free.push(key);
    const urgent = this.#waiting.findIndex((waiter) => waiter.urgent);
    const next = urgent >= 0 ? urgent : this.#free.length > 1 ? 0 : -1;
    if (next < 0 || !this.#waiting[next]) return;
    const [waiter] = this.#waiting.splice(next, 1);
    waiter!.give(this.#free.pop()!);
  }
}

/** Fee keys, all derived from one secret so there is only one to look after. */
export const channelKeys = (secret: string, count: number) =>
  Array.from({ length: count }, (_, i) =>
    Keypair.fromRawEd25519Seed(createHash("sha256").update(`${secret}:${i}`).digest()),
  );

export function submitter(server: rpc.Server, passphrase: string, channels: Channels) {
  /** Returns the transaction's hash once the network has taken it. */
  return async function submit({ func, auth, urgent }: Request): Promise<string> {
    const payer = await channels.take(urgent);
    let sent: rpc.Api.SendTransactionResponse | undefined;
    try {
      const source = await server.getAccount(payer.publicKey());
      const tx = new TransactionBuilder(source, {
        fee: String(BID),
        networkPassphrase: passphrase,
      })
        .addOperation(Operation.invokeHostFunction({ func, auth }))
        .setTimeout(120)
        .build();
      // "enforce" checks the signatures given and never fills in missing ones.
      const sim = await server.simulateTransaction(tx, undefined, "enforce");
      if (rpc.Api.isSimulationError(sim)) {
        throw new Refused(422, "The network would refuse this call.");
      }
      const ready = rpc.assembleTransaction(tx, sim).build();
      const signs = ready.operations.flatMap((op) =>
        op.type === "invokeHostFunction" ? (op.auth ?? []) : [],
      );
      if (signs.length !== auth.length) {
        throw new Refused(422, "This call needs a signature it doesn’t have.");
      }
      if (BigInt(ready.fee) > MAX_FEE) throw new Refused(422, "This call costs too much to relay.");
      ready.sign(payer);
      sent = await server.sendTransaction(ready);
      if (sent.status !== "PENDING") {
        throw new Refused(503, "The network is busy. Try again in a moment.");
      }
      return sent.hash;
    } finally {
      const release = () => channels.giveBack(payer);
      // Hold the fee account until its transaction lands or expires.
      if (sent?.status === "PENDING") {
        void server.pollTransaction(sent.hash, { attempts: 60 }).then(release, release);
      } else {
        release();
      }
    }
  };
}
