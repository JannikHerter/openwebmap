# The size of search.wasm as owm-ffi builds it, with my newest owm-search: ffi-size.sh [LINES]. Half a minute.
set -e; S=$(cd "$(dirname "$0")" && pwd); W=$S/..; source $W/env.sh; export CARGO_TARGET_DIR=$W/target-search/review
N=${N:-/home/jannikh/.t3/worktrees/openwebmap/engine-search-browser}
rsync -a --delete engine/crates/owm-search/ $N/engine/crates/owm-search/
cd $N/engine; f=$CARGO_TARGET_DIR/wasm32-unknown-unknown/wasm/owm_ffi.wasm
nice cargo build -j1 --profile wasm --target wasm32-unknown-unknown -p owm-ffi --no-default-features --features search --config 'profile.wasm.strip=false' ${LEVEL:+--config "profile.wasm.opt-level=\"$LEVEL\""} 2>&1 | grep -E "^(error|warning)" -A9 || true
node $S/wasm-size.mjs $f ${1:-0}
