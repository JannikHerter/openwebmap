# Reverse questions of holdout 2 and 3 on two pack programs: reverse.sh PACK TOOL TOOL… Rates, and what one costs with nothing loaded (every 10th).
S=$(cd "$(dirname "$0")" && pwd); pack=$1; shift
one() { local A=$1 port=$2; "$A" serve --pack "$pack" --listen 127.0.0.1:$port --workers 1 2> /dev/null & local pid=$!
  scripts/dev/wait-http.sh http://127.0.0.1:$port/status --timeout 20 > /dev/null
  nice node apps/geocoder/eval/run.ts --queries "${Q:-$S/reverse.jsonl}" --engine pack=http://127.0.0.1:$port --concurrency 1 --out "$S/log/reverse-$port.json" 2>&1 | grep "^all  *[0-9]"; kill $pid
  node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse);l.forEach((x,i)=>i%10||console.log("/reverse?"+new URLSearchParams(x.params)))' "${Q:-$S/reverse.jsonl}" | while read -r u; do "$A" ask --pack "$pack" "$u" 2>&1 | grep -o "round_trips: [0-9]*.*bytes: [0-9]*"; done | tr -d ',' | awk '{t+=$2; b+=$NF; n++; if ($NF>m) m=$NF} END {printf "  cold: mean %.1f trips %.0f kB, max %.0f kB (%d)\n", t/n, b/n/1000, m/1000, n}'; }
i=0; for t in "$@"; do one "$t" $((2390 + i)) > "$S/log/reverse-$i.txt" & i=$((i + 1)); done; wait
for ((k = 0; k < i; k++)); do cat "$S/log/reverse-$k.txt"; done
