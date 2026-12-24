# One reader with a cache against itself with an empty one for each request: the answers must be the same. cold.sh PACK BIN [N=0] [FILE…]. From the repo's root.
S=$(cd "$(dirname "$0")" && pwd); pack=$1; bin=$2; n=${3:-0}; shift 3; [ -x "$bin" ] || bin=$S/bin/$bin; [ $# -gt 0 ] || set -- $S/number-begin.jsonl $S/inside.jsonl $S/other-paths.jsonl
p=$((2500 + RANDOM % 200)); "$bin" serve --pack "$pack" --listen 127.0.0.1:$p --workers 1 2> /dev/null & a=$!
"$bin" serve --pack "$pack" --listen 127.0.0.1:$((p + 250)) --workers 1 --store 0 2> /dev/null & b=$!
trap 'kill $a $b' EXIT
for x in $p $((p + 250)); do scripts/dev/wait-http.sh http://127.0.0.1:$x/status --timeout 60 > /dev/null; done
nice node $S/same-pack.mjs http://127.0.0.1:$p http://127.0.0.1:$((p + 250)) "$n" "$@"
