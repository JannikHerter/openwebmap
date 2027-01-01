#!/usr/bin/env bash
# the app's search module of several commits, with the functions' sizes: sizes.sh NAME=COMMIT…
set -euo pipefail
rustup target add wasm32-unknown-unknown; mkdir -p out
build() { # DIR NAME [CONFIG…]
  (cd "$1/engine"; shift 2; RUSTFLAGS="-Cllvm-args=-inline-threshold=10" CARGO_TARGET_DIR=$RUNNER_TEMP/t-$n CARGO_BUILD_JOBS=2 cargo build -q --locked -p owm-ffi --no-default-features --features search --profile wasm --target wasm32-unknown-unknown "$@")
}
for pair in "$@"; do
  n=${pair%%=*}
  (git worktree add -q "$RUNNER_TEMP/$n" "${pair#*=}"
   build "$RUNNER_TEMP/$n" "$n"; f=$RUNNER_TEMP/t-$n/wasm32-unknown-unknown/wasm/owm_ffi.wasm
   echo "SIZE $n $(stat -c %s "$f") $(brotli -q 11 -c "$f" | wc -c)"
   build "$RUNNER_TEMP/$n" "$n" --config 'profile.wasm.strip="debuginfo"'
   node trial/wasm-size.mjs "$f" 4000 > "out/$n.txt"; echo "== $n"; head -45 "out/$n.txt") &
done
bad=; for j in $(jobs -p); do wait "$j" || bad=1; done; [ -z "$bad" ]
