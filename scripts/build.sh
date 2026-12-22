#!/usr/bin/env bash
# Builds every contract to wasm. Needs stellar-cli 30+.
set -euo pipefail
cd "$(dirname "$0")/.."
stellar contract build --locked
