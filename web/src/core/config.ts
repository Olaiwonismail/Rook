declare const __DEPLOYMENT__: Record<
  "ROOK" | "FACTORY" | "ML_DSA_VERIFIER" | "TOKEN" | "FAUCET",
  string
>;

export const contracts = {
  rook: __DEPLOYMENT__.ROOK,
  factory: __DEPLOYMENT__.FACTORY,
  mlDsaVerifier: __DEPLOYMENT__.ML_DSA_VERIFIER,
  token: __DEPLOYMENT__.TOKEN,
  faucet: __DEPLOYMENT__.FAUCET,
};

export const network = {
  passphrase: "Test SDF Network ; September 2015",
  rpc: "https://soroban-testnet.stellar.org",
};

/** The token has 7 decimal places. */
export const UNIT = 10_000_000n;
