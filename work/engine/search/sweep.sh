# What limits bring and cost: sweep.sh NAME PACK "LIMITS" "LIMITS" … From the repo's root, two at once, about a minute for four.
# For each: how many of the queries NAME lost against the server are found again, and the traffic of the typed searches
# (EVERY=120: 32 of them, for comparing limits with each other only; the numbers to report come from all-measure.sh, 96). It doesn't see what a limit loses anew: all-measure.sh does.
S=$(cd "$(dirname "$0")" && pwd); name=$1; pack=$2; shift 2; A=$S/../target-search/ask/release/search-pack; T=$(mktemp -d); trap 'rm -r "$T"' EXIT
exec 9> $S/log/tool.lock; flock -s 9
node "$S/lost-queries.mjs" "$name" > "$T/lost.jsonl"
one() { # NUMBER LIMITS…
  local i=$1 port=$((2400 + $1)); shift
  "$A" serve --pack "$pack" --listen 127.0.0.1:$port --workers 1 "$@" 2> /dev/null & local pid=$!
  scripts/dev/wait-http.sh http://127.0.0.1:$port/status --timeout 30 > /dev/null
  nice node apps/geocoder/eval/run.ts --queries "$T/lost.jsonl" --engine pack=http://127.0.0.1:$port --concurrency 1 --out "$T/$i.json" > /dev/null 2>&1; kill $pid
  nice "$A" typing --pack "$pack" --queries "$S/holdout23.jsonl" --every ${EVERY:-120} --worst 1 "$@" > "$T/$i.txt"
  { echo "== ${*:-now}: found again $(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).results.filter((r) => r.engines.pack.at5).length)' "$T/$i.json") of $(wc -l < "$T/lost.jsonl")"
    awk '/^(pasted|first letter|each further letter \(|a whole search, all)/ { h = $0; sub(/ \(.*|, (nothing|all).*/, "", h) } /^[a-z]/ { if ($0 !~ /^(pasted|first letter|each further letter \(|a whole search, all)/) h = "" }
         h && /round trips|kB/ { printf "%-20s %-12s p50 %7s p95 %7s mean %7s\n", h, $1, $(NF-6), $(NF-4), $NF }' "$T/$i.txt"; } > "$T/$i.out"
}
i=0; for limits in "$@"; do one $i $limits & i=$((i + 1)); [ $((i % 2)) = 0 ] && wait; done; wait
for ((k = 0; k < i; k++)); do cat "$T/$k.out"; done
