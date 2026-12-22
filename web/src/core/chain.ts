/** Reading from and writing to the network. */
import { rpc } from "@stellar/stellar-sdk";
import {
  Account,
  authorizeEntry,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  scValToNative,
  StrKey,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk/base";
import { contracts, network } from "./config";
import { accountSignature } from "./orders";

export const server = new rpc.Server(network.rpc);

/** Ledgers an account signature stays valid: about 5 minutes. */
const SIGNATURE_LEDGERS = 60;

/** Mirrors `RookError` in `contracts/rook/src/lib.rs`. */
const REASONS: Record<number, string> = {
  1: "This account doesn’t use Rook.",
  4: "The account is frozen while a takeover is pending.",
  5: "There is no takeover to finish.",
  6: "The takeover’s wait hasn’t ended yet.",
  7: "The spending key isn’t allowed to do that.",
  8: "The spending key didn’t sign this.",
  9: "That is more than the daily limit has left.",
  10: "The amount must be more than zero.",
  11: "A signature doesn’t match the account’s keys.",
  12: "Those keys are repeated or already used.",
  13: "That backup has already been used.",
  14: "Delays must be between 1 minute and 30 days.",
  16: "The queue is full. Send or cancel a payment first.",
  17: "That payment is no longer in the queue.",
};

export class RookRefused extends Error {
  constructor(readonly code: number) {
    super(REASONS[code] ?? `Rook refused this (error ${code}).`);
  }
}

/** Stellar's token error for spending more than the balance. */
const TOKEN_BALANCE = 10;

/**
 * Finds why a simulation failed. Error numbers mean different things in
 * different contracts, so each one is read together with its contract.
 */
function explain(failure: rpc.Api.SimulateTransactionErrorResponse): Error {
  for (const { event } of failure.events) {
    if (!event.contractId) continue;
    const [topic, error] = event.body.value.topics;
    if (topic?.type !== "scvSymbol" || error?.type !== "scvError") continue;
    if (scValToNative(topic) !== "error" || error.value.type !== "sceContract") continue;
    const contract = StrKey.encodeContract(event.contractId.toXdr());
    const code = error.value.contractCode;
    if (contract === contracts.rook) return new RookRefused(code);
    if (contract === contracts.token && code === TOKEN_BALANCE) {
      return new Error("The account doesn’t hold that much.");
    }
  }
  return new Error("The network refused this transaction.", { cause: failure.error });
}

export interface Call {
  contract: string;
  method: string;
  args: xdr.ScVal[];
}

async function simulate(tx: Parameters<typeof server.simulateTransaction>[0]) {
  const result = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(result)) throw explain(result);
  return result;
}

const build = (source: Account, op: xdr.Operation) =>
  new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: network.passphrase })
    .addOperation(op)
    .setTimeout(120)
    .build();

/** Runs a call without sending it, and returns what it would return. */
export async function read<T>({ contract, method, args }: Call): Promise<T> {
  const nobody = new Account(Keypair.random().publicKey(), "0");
  const sim = await simulate(build(nobody, new Contract(contract).call(method, ...args)));
  return scValToNative(sim.result!.retval) as T;
}

export interface Authorization {
  account: string;
  /** Null when no signature is needed, as for a ready queued payment. */
  sign: ((digest: Uint8Array) => Uint8Array) | null;
}

/** Sends a call. `payer` covers the fee and has no power over the account. */
export async function send<T>(
  payer: Keypair,
  { contract, method, args }: Call,
  as?: Authorization,
): Promise<T> {
  const source = await server.getAccount(payer.publicKey());
  const sequence = source.sequenceNumber();
  const fresh = () => new Account(payer.publicKey(), sequence);
  const operation = (auth: xdr.SorobanAuthorizationEntry[] = []) =>
    Operation.invokeContractFunction({ contract, function: method, args, auth });

  let tx = build(fresh(), operation());
  let sim = await simulate(tx);

  if (as) {
    const expires = sim.latestLedger + SIGNATURE_LEDGERS;
    const auth = await Promise.all(
      (sim.result?.auth ?? []).map((entry) =>
        authorizeEntry(
          entry,
          async (_preimage, payload) => ({
            address: as.account,
            signatureScVal: accountSignature(as.account, payload, as.sign),
          }),
          expires,
          network.passphrase,
          as.account,
        ),
      ),
    );
    // Simulate again with the signature, so the account's own checks run and
    // their cost is included.
    tx = build(fresh(), operation(auth));
    sim = await simulate(tx);
  }

  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(payer);
  const sent = await server.sendTransaction(ready);
  if (sent.status !== "PENDING") {
    throw new Error("The network didn’t accept the transaction. Try again in a moment.", {
      cause: sent,
    });
  }
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error("The transaction failed after it was sent. Nothing changed.", { cause: done });
  }
  return (done.returnValue ? scValToNative(done.returnValue) : undefined) as T;
}
