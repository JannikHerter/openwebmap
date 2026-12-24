# Correct addresses with a number OSM lacks, and the first review's examples (raised.mjs): raised.sh
S=$(cd "$(dirname "$0")" && pwd); D=/home/jannikh/.t3/projects/openwebmap/data
"$S/bin/geocoder-base" serve --index $D/geocoder/index --listen 127.0.0.1:2345 --workers 1 2> /dev/null & a=$!
"$S/bin/geocoder-typos2" serve --index $D/geocoder/index --listen 127.0.0.1:2346 --workers 1 2> /dev/null & b=$!
trap 'kill $a $b' EXIT
for p in 2345 2346; do scripts/dev/wait-http.sh http://127.0.0.1:$p/status --timeout 60 > /dev/null; done
nice node "$S/raised.mjs" http://127.0.0.1:2345 http://127.0.0.1:2346
