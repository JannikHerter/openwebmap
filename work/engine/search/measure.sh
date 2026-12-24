# (shares a lock with build.sh: a run never starts with the tool of before a build)
# Measures a pack with some limits: measure.sh NAME PACK [LIMITS…]
S=$(cd "$(dirname "$0")" && pwd); P=$S/../target-search/ask/release/search-pack; exec 9> $S/log/tool.lock; flock -s 9; name=$1; pack=$2; shift 2
$P typing --pack $pack --queries ${SET:-$S/lux.jsonl} --every ${EVERY:-16} --worst 5 "$@" > $S/log/$name-typing.txt & bash $S/eval.sh $name $pack ${SET:-$S/lux.jsonl} "$@" > $S/log/$name-eval.txt & wait
echo "=== $name $* (tool of $(date -r $P +%H:%M:%S))"; grep -A4 -E "^(pasted|first|each further letter \(|a whole search, all)" $S/log/$name-typing.txt | grep -E "trips|kB|^[a-z]" ; grep -E "depend|MB" $S/log/$name-typing.txt; grep -E "typo|address|prefix_5|prefix_8|all  " $S/log/$name-eval.txt
