#!/usr/bin/env bash
# Deploys Rook to testnet and writes the contract IDs to deployments/testnet.env.
# Run scripts/build.sh first. Uses a throwaway key called `rook-testnet`, which
# it creates and funds from friendbot if you don't have one.
set -euo pipefail
cd "$(dirname "$0")/.."
WASM="${CARGO_TARGET_DIR:-$PWD/target}/wasm32v1-none/release"
KEY=rook-testnet
NET=(--source "$KEY" --network testnet --quiet)

stellar keys address "$KEY" >/dev/null 2>&1 || stellar keys generate "$KEY" --network testnet --fund

deploy() { stellar contract deploy --wasm "$WASM/$1.wasm" "${NET[@]}" -- "${@:2}"; }

OTS_VERIFIER=$(deploy rook_ots_verifier)
echo "one-time verifier  $OTS_VERIFIER"
ML_DSA_VERIFIER=$(deploy rook_ml_dsa_verifier)
echo "ML-DSA verifier    $ML_DSA_VERIFIER"
ROOK=$(deploy rook_policy --ots_verifier "$OTS_VERIFIER")
echo "Rook policy        $ROOK"
ACCOUNT_WASM=$(stellar contract upload --wasm "$WASM/rook_account.wasm" "${NET[@]}")
FACTORY=$(deploy rook_factory --config \
  "{\"account_wasm\":\"$ACCOUNT_WASM\",\"rook\":\"$ROOK\",\"ml_dsa_verifier\":\"$ML_DSA_VERIFIER\"}")
echo "factory            $FACTORY"

# Test dollars. Each run makes its own issuer, because the faucet becomes the
# token's only admin.
stellar keys generate rook-testnet-issuer --network testnet --fund --overwrite >/dev/null
ISSUER=$(stellar keys address rook-testnet-issuer)
TOKEN=$(stellar contract asset deploy --asset "USDC:$ISSUER" --source rook-testnet-issuer --network testnet --quiet)
echo "test USDC          $TOKEN"

# Hands out test dollars, so a new account has something to lose.
FAUCET=$(deploy rook_test_faucet --token "$TOKEN")
stellar contract invoke --id "$TOKEN" --source rook-testnet-issuer --network testnet --quiet --send=yes -- set_admin --new_admin "$FAUCET" >/dev/null
echo "faucet             $FAUCET"

mkdir -p deployments
cat > deployments/testnet.env <<IDS
OTS_VERIFIER=$OTS_VERIFIER
ML_DSA_VERIFIER=$ML_DSA_VERIFIER
ROOK=$ROOK
ACCOUNT_WASM=$ACCOUNT_WASM
FACTORY=$FACTORY
TOKEN=$TOKEN
FAUCET=$FAUCET
IDS
