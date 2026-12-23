/**
 * Decides which calls the relayer will pay for.
 *
 * The relayer signs the transaction with its own fee key, so a call must never
 * be able to use that signature for anything else. Two rules see to that: only
 * the calls listed here go through, and every authorization must belong to the
 * Rook account in the call, never to the transaction's source.
 */
import { Address, xdr } from "@stellar/stellar-sdk/base";

export interface Contracts {
  rook: string;
  factory: string;
  token: string;
  faucet: string;
}

/** A request the relayer turns down, with the HTTP status to answer. */
export class Refused extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Request {
  func: xdr.HostFunction;
  auth: xdr.SorobanAuthorizationEntry[];
  /** Freezing and taking over goes ahead of ordinary payments. */
  urgent: boolean;
}

const notAllowed = () => new Refused(403, "The relayer only pays for calls to Rook accounts.");

const ROOK_CALLS = ["start_takeover", "finish_takeover", "two_keys"];
const QUEUE_CALLS = ["queue_payment", "cancel_payment"];

const addressOf = (val: xdr.ScVal | undefined) =>
  val?.type === "scvAddress" ? Address.fromScVal(val).toString() : null;
const symbolOf = (val: xdr.ScVal | undefined) =>
  val?.type === "scvSymbol" ? String(val.value) : null;

/** The account that must authorize this call, or null if none is needed. */
function signerFor(contracts: Contracts, call: xdr.InvokeContractArgs): string | null {
  const contract = Address.fromScAddress(call.contractAddress).toString();
  const method = String(call.functionName);
  const [first, second] = call.args;

  if (contract === contracts.rook && ROOK_CALLS.includes(method)) return null;
  if (contract === contracts.factory && method === "create") return null;
  if (contract === contracts.faucet && method === "drip") return null;
  if (contract === contracts.token && method === "transfer") {
    const from = addressOf(first);
    // Contract accounts only. An ordinary account can pay its own fee.
    if (from?.startsWith("C")) return from;
  }
  if (
    method === "execute" &&
    addressOf(first) === contracts.rook &&
    QUEUE_CALLS.includes(symbolOf(second) ?? "")
  ) {
    return contract;
  }
  throw notAllowed();
}

export function readRequest(contracts: Contracts, body: unknown): Request {
  const { func: rawFunc, auth: rawAuth } = (body ?? {}) as { func?: unknown; auth?: unknown };
  let func: xdr.HostFunction;
  let auth: xdr.SorobanAuthorizationEntry[];
  try {
    if (typeof rawFunc !== "string" || !Array.isArray(rawAuth) || rawAuth.length > 1) throw 0;
    func = xdr.HostFunction.fromXdr(rawFunc, "base64");
    auth = rawAuth.map((entry) => xdr.SorobanAuthorizationEntry.fromXdr(entry, "base64"));
  } catch {
    throw new Refused(400, "That request isn’t a Soroban call.");
  }
  if (func.type !== "hostFunctionTypeInvokeContract") throw notAllowed();

  const signer = signerFor(contracts, func.value);
  if (auth.length !== (signer ? 1 : 0)) throw notAllowed();
  for (const { credentials } of auth) {
    if (
      credentials.type !== "sorobanCredentialsAddress" &&
      credentials.type !== "sorobanCredentialsAddressV2"
    ) {
      throw notAllowed();
    }
    if (Address.fromScAddress(credentials.value.address).toString() !== signer) throw notAllowed();
  }
  const contract = Address.fromScAddress(func.value.contractAddress).toString();
  return { func, auth, urgent: contract === contracts.rook };
}
