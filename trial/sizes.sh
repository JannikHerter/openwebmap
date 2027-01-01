#!/usr/bin/env bash
# the app's search module of several commits, with the functions' sizes: sizes.sh NAME=COMMIT…
set -euo pipefail
(cd engine && cargo --version && rustup target add wasm32-unknown-unknown); mkdir -p out
build() { # DIR NAME [CONFIG…]
  (cd "$1/engine"; shift 2; RUSTFLAGS="-Cllvm-args=-inline-threshold=10" CARGO_TARGET_DIR=$RUNNER_TEMP/t-$n CARGO_BUILD_JOBS=2 cargo build -q --locked -p owm-ffi --no-default-features --features search --profile wasm --target wasm32-unknown-unknown "$@")
}
for pair in "$@"; do
  n=${pair%%=*}
  (git worktree add -q "$RUNNER_TEMP/$n" "${pair#*=}"
   build "$RUNNER_TEMP/$n" "$n"; f=$RUNNER_TEMP/t-$n/wasm32-unknown-unknown/wasm/owm_ffi.wasm
   echo "SIZE $n $(stat -c %s "$f") $(brotli -q 11 -c "$f" | wc -c)"
   build "$RUNNER_TEMP/$n" "$n" --config 'profile.wasm.strip="debuginfo"'
   node trial/wasm-size.mjs "$f" 4000 > "out/$n.txt"; echo "== $n"; head -30 "out/$n.txt") &
done
bad=; for j in $(jobs -p); do wait "$j" || bad=1; done
# the newest with other settings, two at a time
try() { # NAME FLAGS CONFIG…
  local v=$1 flags=$2 args=(); shift 2; for c in "$@"; do args+=(--config "$c"); done
  (cd "$RUNNER_TEMP/now/engine"; RUSTFLAGS="$flags" CARGO_TARGET_DIR=$RUNNER_TEMP/v-$v CARGO_BUILD_JOBS=2 cargo build -q --locked -p owm-ffi --no-default-features --features search --profile wasm --target wasm32-unknown-unknown "${args[@]}"
   f=$RUNNER_TEMP/v-$v/wasm32-unknown-unknown/wasm/owm_ffi.wasm; echo "SIZE $v $(stat -c %s "$f") $(brotli -q 11 -c "$f" | wc -c)") || echo "SIZE $v failed"
}
I="-Cllvm-args=-inline-threshold=10" P=profile.wasm.package
try serde-z "$I" "$P.serde_json.opt-level=\"z\"" "$P.serde_core.opt-level=\"z\"" &
try inline-0 "-Cllvm-args=-inline-threshold=0" & wait
try store-z "$I" "$P.owm-store.opt-level=\"z\"" &
try miniz-z "$I" "$P.miniz_oxide.opt-level=\"z\"" & wait
try ffi-z "$I" "$P.owm-ffi.opt-level=\"z\"" &
try outline "$I -Cllvm-args=-enable-machine-outliner=always" & wait
[ -z "$bad" ]
