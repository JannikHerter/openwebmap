# Both sets of made misspellings at once, and their traffic (pasted): both-slips.sh NAME PACK [limits]   About a minute.
S=$(cd "$(dirname "$0")" && pwd); n=$1; p=$2; shift 2
for k in 7 7b; do bash "$S/slips.sh" $n$k "$p" "$S/slips-$k.jsonl" "$@" 2>&1 | tr '\r' '\n' | grep -v "^x:" > "$S/log/$n$k.txt" & done
wait; for k in 7 7b; do grep -E "^all|^kind address|empty\)$" "$S/log/$n$k.txt" | head -${ROWS:-14}; done
