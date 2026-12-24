# Which limit loses the places the server finds: causes.sh NAME PACK. From the repo's root, under a minute.
# Asks only the holdout queries that NAME lost against the server (first five), each with one limit raised at a time, two at once.
# Prints for each query which raised limits find it. "none": it is the pack's content or layout, not a limit.
S=$(cd "$(dirname "$0")" && pwd); name=$1; pack=$2; A=$S/../target-search/ask/release/search-pack; T=$(mktemp -d); trap 'rm -r "$T"' EXIT
exec 9> $S/log/tool.lock; flock -s 9
node "$S/lost-queries.mjs" "$name" > "$T/lost.jsonl"; echo "$(wc -l < "$T/lost.jsonl") lost"
run() { # LABEL LIMITS…
  local label=$1 port=$2; shift 2
  "$A" serve --pack "$pack" --listen 127.0.0.1:$port --workers 1 "$@" 2> /dev/null & local pid=$!
  scripts/dev/wait-http.sh http://127.0.0.1:$port/status --timeout 30 > /dev/null
  nice node apps/geocoder/eval/run.ts --queries "$T/lost.jsonl" --engine pack=http://127.0.0.1:$port --concurrency 1 --out "$T/$label.json" > /dev/null 2>&1; kill $pid
}
big=1000000000
sets=("now" "ring --near-places 100000 --near-areas 24" "blocks --buckets 12" "alone --alone 200000" "together --together 400000" "parts --parts 8"
  "streets --streets 64" "town --named-areas 64 --typing-areas 24" "typos --like 12 --typo-areas 9 --typo-places 100000 --near-areas 24" "work --work $big"
  "all --near-places 100000 --near-areas 24 --buckets 12 --alone 200000 --together 400000 --anywhere 800000 --parts 8 --streets 64 --named-areas 64 --typing-areas 24 --like 12 --typo-areas 9 --typo-places 100000 --work $big")
for i in "${!sets[@]}"; do set -- ${sets[$i]}; label=$1; shift; run "$label" $((2380 + i)) "$@" & [ $((i % 2)) = 1 ] && wait; done; wait
node -e '
const fs = require("fs"), T = process.argv[1], labels = process.argv.slice(2), by = new Map(), sum = new Map();
for (const l of labels) for (const r of JSON.parse(fs.readFileSync(`${T}/${l}.json`)).results) { const e = by.get(r.id) ?? { ...r, ok: [] }; by.set(r.id, e); if (r.engines.pack.at5) e.ok.push(l); }
const rows = [...by.values()].map((e) => { const one = e.ok.filter((l) => l !== "all"); return [one.join(" ") || (e.ok.length ? "several" : "none"), e.category, e.country, e.q]; }).sort();
for (const r of rows) { console.log(r[0].padEnd(28), String(r[1]).padEnd(13), r[2], r[3]); sum.set(r[0], (sum.get(r[0]) ?? 0) + 1); }
console.log(); for (const [k, n] of [...sum].sort((a, b) => b[1] - a[1])) console.log(String(n).padStart(4), k);' "$T" "${sets[@]%% *}"
