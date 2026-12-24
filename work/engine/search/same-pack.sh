# Two readers on the same pack, all answers compared: same-pack.sh PACK OLD NEW [N=60] (names in bin/ or paths). From the repo's root.
S=$(cd "$(dirname "$0")" && pwd); D=/home/jannikh/.t3/projects/openwebmap/data; pack=$1; n=${4:-60}; bin() { [ -x "$S/bin/$1" ] && echo "$S/bin/$1" || echo "$1"; }
p=$((2400 + RANDOM % 40)); "$(bin "$2")" serve --pack "$pack" --listen 127.0.0.1:$p --workers 1 2> /dev/null & a=$!
"$(bin "$3")" serve --pack "$pack" --listen 127.0.0.1:$((p + 50)) --workers 1 2> /dev/null & b=$!
trap 'kill $a $b' EXIT
for x in $p $((p + 50)); do scripts/dev/wait-http.sh http://127.0.0.1:$x/status --timeout 60 > /dev/null; done
nice node $S/same-pack.mjs http://127.0.0.1:$p http://127.0.0.1:$((p + 50)) "$n" $D/geocoder-holdout2/holdout2.jsonl $D/geocoder-holdout3/holdout3.jsonl $S/other-paths.jsonl $S/inside.jsonl $S/log/many.jsonl $S/number-begin.jsonl
