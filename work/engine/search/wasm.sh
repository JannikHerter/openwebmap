# The search module's size: wasm.sh [LINES]. Builds it with the profile `wasm`, with opt-level s and z; the names stay in
# a copy for the list of what is in it. Run in the repo's root.
W=$(cd "$(dirname "$0")/.." && pwd); source "$W/env.sh"; export CARGO_TARGET_DIR=$W/target-search
cd engine/tools/search-module; f=$CARGO_TARGET_DIR/wasm32-unknown-unknown/wasm/search_module.wasm
for level in '"s"' '"z"'; do
  nice cargo build -j2 --target wasm32-unknown-unknown --profile wasm --config "profile.wasm.opt-level=$level" --config 'profile.wasm.strip=false' 2>&1 | grep -E "^error|-->"
  cp "$f" "$W/search/log/module-${level//\"/}.wasm"
  echo "== opt-level $level"; node "$W/search/wasm-size.mjs" "$f" "${1:-25}"
done
