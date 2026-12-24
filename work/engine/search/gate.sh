# The whole gate for a pack, about 10 minutes, 2 to 3 cores: gate.sh NAME PACK [limits]. Correct questions, then all misspelt sets (fresh: never tuned on) and their traffic.
S=$(cd "$(dirname "$0")" && pwd); n=$1; p=$2; shift 2
BASE=$S/town bash $S/all-measure.sh $n $p "$@"
bash $S/both-slips.sh $n $p "$@"
echo "== fresh"; bash $S/slips.sh ${n}fresh $p $S/slips-fresh.jsonl "$@"
echo "== pasted, misspelt"; $S/../target-search/ask/release/search-pack pasted --pack $p --queries $S/slips-120.jsonl --every 1 "$@" | head -8
