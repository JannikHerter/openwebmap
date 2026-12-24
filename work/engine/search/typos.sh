# The branch t3/search-address-typos against its base, on every query of holdout 2 and 3 and the open questions: typos.sh
# Needs bin/geocoder-base (built from t3/engine-foundation) and bin/geocoder-typos2 (from the branch). About 6 minutes, 2 cores.
# log/typos.txt: rates, latency (one request at a time, both engines in turn), every changed answer.
S=$(cd "$(dirname "$0")" && pwd); D=/home/jannikh/.t3/projects/openwebmap/data
"$S/bin/geocoder-base" serve --index $D/geocoder/index --listen 127.0.0.1:2345 --workers 1 2> /dev/null & a=$!
"$S/bin/geocoder-typos2" serve --index $D/geocoder/index --listen 127.0.0.1:2346 --workers 1 2> /dev/null & b=$!
trap 'kill $a $b' EXIT
for p in 2345 2346; do scripts/dev/wait-http.sh http://127.0.0.1:$p/status --timeout 60 > /dev/null; done
cat $D/geocoder-holdout{2,3}/holdout[23].jsonl > "$S/holdout23.jsonl"
python3 -I "$S/open.py" - http://127.0.0.1:2346 de,nl,be,lu,at,ch,li,fr,mc,dk,cz,si http://127.0.0.1:2345
# (the first round only brings the index into memory: whoever comes first would wait for the disk)
for k in 2 3 2 3; do
  nice node apps/geocoder/eval/run.ts --queries $D/geocoder-holdout$k/holdout$k.jsonl --engine before=http://127.0.0.1:2345 --engine after=http://127.0.0.1:2346 --concurrency 1 --out "$S/typos$k-report.json"
done
node "$S/changed.mjs" "$S/typos2-report.json" "$S/typos3-report.json"
