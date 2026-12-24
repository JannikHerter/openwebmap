# A change of the ranking, against the last state (bin/geocoder-new): Moonshot 11's open questions, and every EVERY-th (10)
# query of holdout 2 and 3. After `cargo build --release` in apps/geocoder: ranking.sh NAME. Keep a good state:
# cp target-search/release/geocoder search/bin/geocoder-new
S=$(cd "$(dirname "$0")" && pwd); D=/home/jannikh/.t3/projects/openwebmap/data; name=$1; every=${EVERY:-10}
cp "$S/../target-search/release/geocoder" "$S/bin/geocoder-$name"
"$S/bin/geocoder-new" serve --index $D/geocoder/index --listen 127.0.0.1:2333 --workers 2 2> /dev/null & a=$!
"$S/bin/geocoder-$name" serve --index $D/geocoder/index --listen 127.0.0.1:2334 --workers 2 2> /dev/null & b=$!
trap 'kill $a $b' EXIT
for p in 2333 2334; do scripts/dev/wait-http.sh http://127.0.0.1:$p/status --timeout 60 > /dev/null; done
python3 -I "$S/open.py" - http://127.0.0.1:2334 de,nl,be,lu,at,ch,li http://127.0.0.1:2333
cat $D/geocoder-holdout{2,3}/holdout[23].jsonl | awk -v n="$every" 'NR % n == 0' > "$S/log/$name-set.jsonl"
nice node apps/geocoder/eval/run.ts --queries "$S/log/$name-set.jsonl" --engine before=http://127.0.0.1:2333 --engine after=http://127.0.0.1:2334 --concurrency 2 --out "$S/$name-report.json" | grep -vE "^  |^$"
for k in at1 at5; do echo "$k:"; node "$S/lost.mjs" "$S/$name-report.json:before" "$S/$name-report.json:after" $k; done
