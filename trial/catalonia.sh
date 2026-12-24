set -euo pipefail
mkdir -p out
node trial/place.ts sct out/sct.json | tee out/place.txt
node trial/diag.ts sct > out/diag.txt
export TRAFFIC_TAR=$PWD/g/traffic.tar TRAFFIC_STATE_DIR=$PWD/state TRAFFIC_COUNTRIES=ES TRAFFIC_SOURCES=sct
node --import ./trial/sct-feed.mjs apps/traffic/src/main.ts > out/service.log 2>&1 & P=$!
timeout 60 bash -c 'until grep -q "live traffic: .* edges (" out/service.log; do sleep 1; done' || true
cut -c1-300 out/service.log
grep VmRSS /proc/$P/status
curl -s localhost:8090/v1/sources | cut -c1-900
kill $P; wait $P 2>/dev/null || true
