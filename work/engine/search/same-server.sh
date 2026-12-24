# Proves that the geocoder still answers as before (stage A): builds it, runs its tests, and compares it with bin/geocoder-old
# on N queries of the holdout sets 2 and 3 with their prefixes, and on /reverse, /brand and /inside: same-server.sh [N=100]
S=$(cd "$(dirname "$0")" && pwd); W=$S/..; D=/home/jannikh/.t3/projects/openwebmap/data; n=${1:-100}
source "$W/env.sh"; export CARGO_TARGET_DIR=${TARGET:-$W/target-search}
(cd apps/geocoder && nice cargo build --release -j2 2>&1 | grep -E "^(error|warning)|-->|Finished" && nice cargo test --release -j2 2>&1 | grep -E "^test result|FAILED|panicked") || exit 1
cp "$CARGO_TARGET_DIR/release/geocoder" "$S/bin/geocoder-new"
"$S/bin/${OLD:-geocoder-old}" serve --index $D/geocoder/index --listen 127.0.0.1:2331 --workers 2 2> /dev/null & a=$!
"$S/bin/geocoder-new" serve --index $D/geocoder/index --listen 127.0.0.1:2332 --workers 2 2> /dev/null & b=$!
trap 'kill $a $b' EXIT
for p in 2331 2332; do scripts/dev/wait-http.sh http://127.0.0.1:$p/status --timeout 60 > /dev/null; done
both="--a http://127.0.0.1:2331 --b http://127.0.0.1:2332 --concurrency 2"
for k in 2 3; do nice node apps/geocoder/eval/diff.ts --queries $D/geocoder-holdout$k/holdout$k.jsonl $both --prefixes --max-queries $n; done
for f in other-paths inside; do nice node apps/geocoder/eval/diff.ts --queries $S/$f.jsonl $both; done
