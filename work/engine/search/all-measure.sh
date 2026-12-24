# Quality and traffic of the pack with the 7 countries with the tool as it is now: all-measure.sh NAME PACK [limits]. 2 to 3 minutes, 2 cores.
# Prints both per category (the server's rates are those of all2/all3-report.json) and what was won and lost against BASE (all).
# NOTYPING=1: only quality. EVERY=40: 96 typed searches.
S=$(cd "$(dirname "$0")" && pwd); D=/home/jannikh/.t3/projects/openwebmap/data; name=$1; pack=$2; shift 2
exec 9> $S/log/tool.lock; flock -s 9; A=$S/../target-search/ask/release/search-pack; port=$((2340 + RANDOM % 40))
"$A" serve --pack "$pack" --listen 127.0.0.1:$port --workers 1 "$@" 2> /dev/null & pid=$!; trap 'kill $pid' EXIT
scripts/dev/wait-http.sh http://127.0.0.1:$port/status --timeout 30 > /dev/null
[ -n "$NOTYPING" ] || { nice "$A" typing --pack "$pack" --queries "$S/holdout23.jsonl" --every ${EVERY:-40} --worst 15 "$@" > "$S/log/$name-typing.txt" & typing=$!; }
for k in 2 3; do nice node apps/geocoder/eval/run.ts --queries $D/geocoder-holdout$k/holdout$k.jsonl --engine pack=http://127.0.0.1:$port --concurrency 1 --out "$S/$name$k-report.json" > /dev/null 2>&1; done
[ -n "$NOTYPING" ] || wait $typing
node $S/rates.mjs $S/$name ${BASE:-$S/all}; [ -n "$NOTYPING" ] || grep -A4 -E "^(pasted|first|each further letter \(|a whole search, all)" $S/log/$name-typing.txt | grep -E "trips|kB|^[a-z]"; [ -n "$NOTYPING" ] || grep "depend" $S/log/$name-typing.txt
