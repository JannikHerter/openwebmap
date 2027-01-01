#!/usr/bin/env bash
# builds the search module in several ways, four at a time: name, bytes, Brotli bytes
set -euo pipefail
cd engine/tools/search-module
rustup target add wasm32-unknown-unknown
cargo fetch --locked -q
one() { # NAME RUSTFLAGS CONFIG…
  local name=$1 flags=$2; shift 2
  local dir=$RUNNER_TEMP/v-$name args=()
  for c in "$@"; do args+=(--config "$c"); done
  if RUSTFLAGS="$flags" CARGO_TARGET_DIR=$dir CARGO_BUILD_JOBS=2 cargo build -q --offline --profile wasm --target wasm32-unknown-unknown --locked "${args[@]}" 2> "$dir.log"; then
    f=$dir/wasm32-unknown-unknown/wasm/search_module.wasm
    echo "SIZE $name $(stat -c %s "$f") $(brotli -q 11 -c "$f" | wc -c)"
  else echo "SIZE $name failed: $(tail -3 "$dir.log" | tr '\n' ' ')"; fi
  rm -rf "$dir"
}
P='profile.wasm.package'
one base "" &
one inline-10 "-Cllvm-args=-inline-threshold=10" & wait
