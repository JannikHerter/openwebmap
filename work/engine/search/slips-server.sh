# The server's answers to made misspellings, once per file: slips-server.sh QUERIES.jsonl …   (slips.sh uses them)
S=$(cd "$(dirname "$0")" && pwd); D=/home/jannikh/.t3/projects/openwebmap/data; port=2397
nice "$S/bin/geocoder-typos2" serve --index $D/geocoder/index --listen 127.0.0.1:$port --workers 1 2> /dev/null & pid=$!; trap 'kill $pid' EXIT
scripts/dev/wait-http.sh http://127.0.0.1:$port/status --timeout 60 > /dev/null
for q in "$@"; do nice node apps/geocoder/eval/run.ts --queries "$q" --engine "x=http://127.0.0.1:$port" --concurrency 1 --out "${q%.jsonl}-server.json" > /dev/null 2>&1; done
