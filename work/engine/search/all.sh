# The pack for the 7 countries of the local index (DE NL BE LU AT CH LI) and its measurements (about an hour, 3 GB of RAM, 4 GB of disk). Start it with
#   scripts/dev/heavy-lock.sh --profile research --max-hold 90 -- bash all.sh [build options]
# Every step leaves its result in log/all-*.txt; a step whose result is there is skipped (delete it to repeat).
S=$(cd "$(dirname "$0")" && pwd); D=/home/jannikh/.t3/projects/openwebmap/data; pack=$S/all.pack
# (copies: a build during the run must not change the tools)
P=$S/bin/all-build; A=$S/bin/all-ask

step() { local out=$S/log/$1.txt; shift; [ -s "$out" ] && return; echo "$(date +%T) $out"; if "$@" > "$out.part" 2>&1; then mv "$out.part" "$out"; else echo "failed: $out.part"; tail -5 "$out.part"; exit 1; fi; }
step all-build nice "$P" build --index $D/geocoder/index --out "$pack" "$@"
tail -45 "$S/log/all-build.txt" | head -24
cat $D/geocoder-holdout2/holdout2.jsonl $D/geocoder-holdout3/holdout3.jsonl > "$S/holdout23.jsonl"
step all-typing nice "$A" typing --pack "$pack" --queries "$S/holdout23.jsonl" --every "${EVERY:-40}" --worst 25
step all-open python3 -I "$S/open.py" "$A" "$pack" de,nl,be,lu,at,ch,li
port=2345
"$A" serve --pack "$pack" --listen 127.0.0.1:$port --workers 3 2> "$S/log/all-serve.log" & pid=$!
trap 'kill $pid' EXIT
scripts/dev/wait-http.sh http://127.0.0.1:$port/status --timeout 30 > /dev/null
for k in 2 3; do
  step all-eval$k nice node apps/geocoder/eval/run.ts --queries $D/geocoder-holdout$k/holdout$k.jsonl --engine pack=http://127.0.0.1:$port \
    --engine server=http://127.0.0.1:2322 --concurrency 3 --out "$S/all$k-report.json"
done
