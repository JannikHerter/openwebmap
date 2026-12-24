#!/usr/bin/env bash
# ./run.sh <command> <args>: builds and runs with the project's toolchain
set -euo pipefail
cd "$(dirname "$0")"
T=$(cd ../toolchain && pwd)
export RUSTUP_HOME=$T/rustup CARGO_HOME=$T/cargo
"$CARGO_HOME/bin/cargo" build --release -j2 -q 2>&1 | grep -E "^(error|warning: unused)" -A6 || true
exec target/release/route-bytes "$@"
