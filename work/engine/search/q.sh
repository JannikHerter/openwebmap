# Questions without a map, first four answers of a pack: q.sh PACK[,TOOL] "q" …
IFS=, read -r pack tool <<< "$1"; shift; S=$(cd "$(dirname "$0")" && pwd)
for q in "$@"; do node -e 'console.log(JSON.stringify({id:1,q:process.argv[1]}))' "$q"; done | "${tool:-$S/../target-search/ask/release/search-pack}" answer --pack "$pack" $LIMITS | python3 -c '
import sys,json
for l in sys.stdin:
  r=json.loads(l); print(r["q"],"→"," | ".join((x.get("name") or x.get("street") or "")+" "+(x.get("housenumber") or "")+" "+(x.get("city") or "") for x in r["results"][:4]))'
