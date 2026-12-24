# WASM's answers against the native tool's: wasm-same.sh PACK QUERIES. After wasm.sh and build.sh.
S=$(cd "$(dirname "$0")" && pwd); port=$((2340 + RANDOM % 40))
"$S/../target-search/ask/release/search-pack" serve --pack "$1" --listen 127.0.0.1:$port --workers 1 2> /dev/null & pid=$!
trap 'kill $pid' EXIT
scripts/dev/wait-http.sh http://127.0.0.1:$port/status --timeout 20 > /dev/null
for l in s z; do echo "opt-level $l"; nice node engine/tools/search-module/run.mjs "$S/log/module-$l.wasm" "$1" "$2" http://127.0.0.1:$port; done
