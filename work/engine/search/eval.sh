# Compares a pack with an earlier report's server numbers: eval.sh NAME PACK SET [LIMITS…]
# Writes NAME-report.json; prints R@1 / R@5 per category and what was lost against BASE (default: server).
S=$(cd "$(dirname "$0")" && pwd); name=$1; pack=$2; set=$3; shift 3
port=$((2340 + RANDOM % 40))
"$S/../target-search/ask/release/search-pack" serve --pack "$pack" --listen 127.0.0.1:$port --workers 2 "$@" 2> "$S/log/$name.log" & pid=$!
trap 'kill $pid' EXIT
scripts/dev/wait-http.sh http://127.0.0.1:$port/status --timeout 20 > /dev/null
node apps/geocoder/eval/run.ts --queries "$set" --engine pack=http://127.0.0.1:$port --concurrency 2 --out "$S/$name-report.json" 2>&1 | grep -vE "^  |^$|queries|latency"
