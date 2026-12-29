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
one all-z "" 'profile.wasm.opt-level="z"' &
one inline-0 "-Cllvm-args=-inline-threshold=0" &
one inline-10 "-Cllvm-args=-inline-threshold=10" & wait
one inline-25 "-Cllvm-args=-inline-threshold=25" &
one inline-60 "-Cllvm-args=-inline-threshold=60" &
one z-others "" "$P.miniz_oxide.opt-level=\"z\"" "$P.owm-store.opt-level=\"z\"" &
one z-search "" "$P.owm-search.opt-level=\"z\"" & wait
one no-loop-vec "-Cllvm-args=-vectorize-loops=false -Cllvm-args=-vectorize-slp=false" &
one paths "--remap-path-prefix=$PWD/../..=e --remap-path-prefix=$HOME/.cargo/registry/src=r" &
one merge "-Cllvm-args=-enable-merge-functions -Cllvm-args=-mergefunc-use-aliases" &
one features "-Ctarget-feature=+nontrapping-fptoint,+sign-ext,+bulk-memory,+mutable-globals" & wait
one tail "-Cllvm-args=-hoist-common-insts=true -Cllvm-args=-sink-common-insts=true" &
one o2 "" 'profile.wasm.opt-level=2' &
one inline-25-z "-Cllvm-args=-inline-threshold=25" 'profile.wasm.opt-level="z"' &
one gvn "-Cllvm-args=-enable-gvn-hoist -Cllvm-args=-enable-gvn-sink" & wait
