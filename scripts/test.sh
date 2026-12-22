#!/usr/bin/env bash
# Builds the contracts, then runs every test against that same wasm.
# Extra arguments go to `cargo test`.
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/build.sh
export ROOK_WASM_DIR="${CARGO_TARGET_DIR:-$PWD/target}/wasm32v1-none/release"
[ $# -gt 0 ] || set -- --
cargo test -p rook-tests "$@" --include-ignored
