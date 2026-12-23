/** Reading from and writing to the network. */
import { rpc } from "@stellar/stellar-sdk";
import {
  Account,
  Address,
  authorizeEntry,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  scValToNative,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk/base";
import { contracts, network } from "./config";
import { accountSignature } from "./orders";

export const server = new rpc.Server(network.rpc);

/** Ledgers an account signature stays valid: about 5 minutes. */
const SIGNATURE_LEDGERS = 60;
const RELAYER_TIMEOUT_MS = 30_000;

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

/** A made-up source. Simulating needs one, but it doesn't have to exist. */
const nobody = () => new Account(Keypair.random().publicKey(), "0");

/** Runs a call without sending it, and returns what it would return. */
export async function read<T>({ contract, method, args }: Call): Promise<T> {
  const sim = await simulate(build(nobody(), new Contract(contract).call(method, ...args)));
  return scValToNative(sim.result!.retval) as T;
}

export interface Authorization {
  account: string;
  /** Null when no signature is needed, as for a ready queued payment. */
  sign: ((digest: Uint8Array) => Uint8Array) | null;
}

/** A call and the authorizations it carries. Anyone can pay to send it. */
interface Signed {
  func: xdr.HostFunction;
  auth: xdr.SorobanAuthorizationEntry[];
}

const invoke = ({ func, auth }: Signed) => Operation.invokeHostFunction({ func, auth });

/** How the relayer says that sending this call again won't help. */
const REFUSALS = [400, 403, 413, 422];

/** The relayer could not be reached or could not reach the network. */
class RelayerDown extends Error {}

async function viaRelayer({ func, auth }: Signed): Promise<string> {
  const body = JSON.stringify({
    func: func.toXdr("base64"),
    auth: auth.map((entry) => entry.toXdr("base64")),
  });
  let response: Response;
  try {
    response = await fetch(network.relayer, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(RELAYER_TIMEOUT_MS),
    });
  } catch (cause) {
    throw new RelayerDown("no answer", { cause });
  }
  const answer = (await response.json().catch(() => ({}))) as { hash?: string; error?: unknown };
  if (response.ok && answer.hash) return answer.hash;
  // Only the relayer's own refusals are final. A busy or limited relayer, or a
  // host that has no relayer at all, must never be what stops a freeze.
  if (REFUSALS.includes(response.status) && typeof answer.error === "string") {
    throw new Error(answer.error);
  }
  throw new RelayerDown(`status ${response.status}`);
}

/**
 * Sends with a new fee key from the test network's faucet. It has no power over
 * the account: it only pays the fee, as the relayer would.
 */
async function directly(signed: Signed): Promise<string> {
  const payer = Keypair.random();
  await server.fundAddress(payer.publicKey());
  const tx = build(await server.getAccount(payer.publicKey()), invoke(signed));
  const ready = rpc.assembleTransaction(tx, await simulate(tx)).build();
  ready.sign(payer);
  const sent = await server.sendTransaction(ready);
  if (sent.status !== "PENDING") {
    throw new Error("The network didn’t accept the transaction. Try again in a moment.", {
      cause: sent,
    });
  }
  return sent.hash;
}

/** Sends a call and waits for it to land. */
export async function send<T>({ contract, method, args }: Call, as?: Authorization): Promise<T> {
  const func = xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: new Address(contract).toScAddress(),
      functionName: method,
      args,
    }),
  );
  let auth: xdr.SorobanAuthorizationEntry[] = [];
  const sim = await simulate(build(nobody(), invoke({ func, auth })));

  if (as) {
    const expires = sim.latestLedger + SIGNATURE_LEDGERS;
    auth = await Promise.all(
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
    // Simulate again with the signature, so the account's own checks run here
    // and a refusal can say why.
    await simulate(build(nobody(), invoke({ func, auth })));
  }

  const hash = await viaRelayer({ func, auth }).catch((error) => {
    if (!(error instanceof RelayerDown)) throw error;
    console.warn("Relayer unavailable, sending directly:", error.message);
    return directly({ func, auth });
  });
  const done = await server.pollTransaction(hash, { attempts: 30 });
  if (done.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
    throw new Error("The network hasn’t confirmed this yet. Check again in a minute.");
  }
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error("The transaction failed after it was sent. Nothing changed.", { cause: done });
  }
  return (done.returnValue ? scValToNative(done.returnValue) : undefined) as T;
}
