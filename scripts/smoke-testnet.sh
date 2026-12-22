#!/usr/bin/env bash
# Runs Rook's key steps on testnet, on two fresh accounts. Takes about 2 minutes.
# Run scripts/deploy-testnet.sh first. All keys used here are public test keys.
set -euo pipefail
cd "$(dirname "$0")/.."
source deployments/testnet.env
cargo build --quiet -p rook-tests --example sign
sign() { "${CARGO_TARGET_DIR:-target}/debug/examples/sign" "$@"; }
NET=(--source rook-testnet --network testnet --quiet)
read_() { stellar contract invoke --id "$1" "${NET[@]}" --send=no -- "${@:2}"; }
send() { stellar contract invoke --id "$1" "${NET[@]}" --send=yes -- "${@:2}"; }

check() { # description, expected text, actual text
  if [[ "$3" == *"$2"* ]]; then echo "ok    $1"; else echo "FAIL  $1: got $3"; exit 1; fi
}
refuse() { # description, Rook error number, command...
  local out
  # --quiet would hide the reason.
  if out=$(NET=(--source rook-testnet --network testnet); "${@:3}" 2>&1); then echo "FAIL  $1: it was accepted"; exit 1; fi
  check "$1" "Error(Contract, #$2)" "$out"
}

spend() { echo "{\"verifier\":\"$ML_DSA_VERIFIER\",\"key\":\"$(sign ml-dsa-public "$1")\"}"; }
keys() { echo "{\"spend\":$(spend "$1"),\"backups\":[\"$(sign ots-public "$2")\",\"$(sign ots-public "$3")\"]}"; }
digest() { read_ "$ROOK" order_digest --account "$1" --order "$2" | tr -d '"'; }
new_account() {
  send "$FACTORY" create --setup "{\"spend_key\":\"$(sign ml-dsa-public 1)\",
    \"backups\":[\"$(sign ots-public 10)\",\"$(sign ots-public 11)\"],
    \"limits\":{\"$TOKEN\":\"100\"},\"queue_delay\":60,\"takeover_delay\":60,
    \"salt\":\"$(openssl rand -hex 32)\"}" | tr -d '"'
}
takeover() { # account, slot, backup seed, new spending seed, next backup seed
  local next sig
  next=$(sign ots-public "$5")
  sig=$(sign ots "$3" "$(digest "$1" "{\"Takeover\":[$(spend "$4"),\"$next\"]}")")
  send "$ROOK" start_takeover --account "$1" --slot "$2" --spend "$(spend "$4")" \
    --next_backup "$next" --backup_sig "$sig"
}

read -r KEY MESSAGE SIG <<<"$(sign rfc)"
check "RFC 8554 signature accepted" true "$(send "$OTS_VERIFIER" verify --hash "$MESSAGE" --key_data "$KEY" --sig_data "$SIG")"
check "RFC 8554 signature with one byte changed refused" false \
  "$(read_ "$OTS_VERIFIER" verify --hash "$MESSAGE" --key_data "$KEY" --sig_data "${SIG%??}00")"
HASH=$(printf '07%.0s' {1..32})
check "ML-DSA-65 signature accepted" true \
  "$(send "$ML_DSA_VERIFIER" verify --hash "$HASH" --key_data "$(sign ml-dsa-public 1)" --sig_data "$(sign ml-dsa 1 "$HASH")")"

A=$(new_account)
echo "      account A $A"
takeover "$A" 0 10 2 20 >/dev/null
STARTED=$SECONDS
check "one backup freezes account A" Frozen "$(read_ "$ROOK" state --account "$A")"
refuse "the takeover cannot finish early" 6 read_ "$ROOK" finish_takeover --account "$A"

B=$(new_account)
echo "      account B $B"
takeover "$B" 1 11 66 67 >/dev/null
check "a thief with a stolen backup freezes account B" Frozen "$(read_ "$ROOK" state --account "$B")"
NEXT=$(keys 1 21 22)
D=$(digest "$B" "{\"TwoKeys\":[\"Rotate\",$NEXT]}")
send "$ROOK" two_keys --account "$B" --action '"Rotate"' --next "$NEXT" --slot 0 \
  --spend_sig "$(sign ml-dsa 1 "$D")" --backup_sig "$(sign ots 10 "$D")" >/dev/null
STATE=$(read_ "$ROOK" state --account "$B")
check "two keys beat the thief's takeover" Normal "$STATE"
check "account B has fresh backups" "$(sign ots-public 21)" "$STATE"

sleep $((STARTED + 70 > SECONDS ? STARTED + 70 - SECONDS : 0))
send "$ROOK" finish_takeover --account "$A" >/dev/null
STATE=$(read_ "$ROOK" state --account "$A")
check "after the wait, account A has the new spending key" "$(sign ml-dsa-public 2)" "$STATE"
check "account A is working again" Normal "$STATE"
echo "all good"
