# The pack on Moonshot 11's open questions (whole and typed) and on the two traps of the typo search for addresses: traps.sh NAME PACK
# From the repo's root. The server to compare with is bin/geocoder-typos2 (same ranking), the traps' base bin/geocoder-base.
S=$(cd "$(dirname "$0")" && pwd); D=/home/jannikh/.t3/projects/openwebmap/data; name=$1; pack=$2; A=$S/../target-search/ask/release/search-pack
exec 9> $S/log/tool.lock; flock -s 9
"$S/bin/geocoder-typos2" serve --index $D/geocoder/index --listen 127.0.0.1:2351 --workers 1 2> /dev/null & a=$!
"$S/bin/geocoder-base" serve --index $D/geocoder/index --listen 127.0.0.1:2352 --workers 1 2> /dev/null & b=$!
"$A" serve --pack "$pack" --listen 127.0.0.1:2353 --workers 1 2> /dev/null & c=$!
trap 'kill $a $b $c' EXIT
for p in 2351 2352 2353; do scripts/dev/wait-http.sh http://127.0.0.1:$p/status --timeout 60 > /dev/null; done
TYPING=1 nice python3 -I "$S/open.py" "$A" "$pack" de,nl,be,lu,at,ch,li http://127.0.0.1:2351 > "$S/log/$name-open.txt" 2>&1 & p=$!
nice node "$S/invented.mjs" http://127.0.0.1:2352 http://127.0.0.1:2353 200 > "$S/log/$name-invented.txt" 2>&1
nice node "$S/raised.mjs" http://127.0.0.1:2352 http://127.0.0.1:2353 200 > "$S/log/$name-raised.txt" 2>&1
wait $p; grep first/first "$S/log/$name-open.txt"; cat "$S/log/$name-invented.txt" "$S/log/$name-raised.txt"
