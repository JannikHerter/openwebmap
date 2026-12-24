# Two servers on the same index, everything at once: versus.sh NAME BEFORE AFTER (names in bin/). From the repo's root, about 2 minutes, 2 cores.
# → log/NAME-changed.txt (holdout 2 and 3, every changed answer), log/NAME-open.txt (Moonshot 11's open questions, TYPING=1 with their
# beginnings; "server" is BEFORE, "pack" is AFTER). Latency here is under load: for a fair one see latency.sh.
S=$(cd "$(dirname "$0")" && pwd); D=/home/jannikh/.t3/projects/openwebmap/data; name=$1; A=http://127.0.0.1:2361 B=http://127.0.0.1:2362
"$S/bin/$2" serve --index $D/geocoder/index --listen ${A#http://} --workers 2 2> /dev/null & a=$!
"$S/bin/$3" serve --index $D/geocoder/index --listen ${B#http://} --workers 2 2> /dev/null & b=$!
trap 'kill $a $b' EXIT
for u in $A $B; do scripts/dev/wait-http.sh $u/status --timeout 60 > /dev/null; done
jobs=()
for k in 2 3; do
  nice node apps/geocoder/eval/run.ts --queries $D/geocoder-holdout$k/holdout$k.jsonl --engine before=$A --engine after=$B --concurrency 1 --out "$S/$name$k-report.json" > "$S/log/$name-$k.txt" 2>&1 & jobs+=($!)
done
nice python3 -I "$S/open.py" - $B de,nl,be,lu,at,ch,li $A > "$S/log/$name-open.txt" 2>&1 & jobs+=($!)
for j in "${jobs[@]}"; do wait $j || echo "a job failed: see log/$name-*.txt"; done
node "$S/changed.mjs" "$S/${name}2-report.json" "$S/${name}3-report.json" > "$S/log/$name-changed.txt"
grep -E "differ in|won,|^(all|typo|full_name) " "$S/log/$name-changed.txt"; grep "first/first" "$S/log/$name-open.txt"; grep -v "first/first" "$S/log/$name-open.txt" | cut -c1-190
