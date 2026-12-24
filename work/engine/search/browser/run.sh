# One browser measurement in a network of its own: run.sh NAME DELAY_MS MBIT [PAIRS.json]   (DELAY one way; SLOW=4 for a phone's CPU)
# FILES: the folder with search.json, its module and the pack (default: files). Result: log/NAME.jsonl
B=$(cd "$(dirname "$0")" && pwd); S=$(dirname "$B"); export WEB=${WEB:-/home/jannikh/.t3/worktrees/openwebmap/engine-search-browser/apps/web}
export NAME=$1 DELAY=$2 RATE=$3 PAIRS=${4:-$B/pairs.json} B S FILES=${FILES:-$B/files}; mkdir -p $B/log
exec unshare -rn bash -c '
  ip link set lo mtu 1500 up
  # (without another interface the browser says it is offline)
  ip link add up0 type dummy; ip address add 10.9.9.1/24 dev up0; ip link set up0 up; ip route add default dev up0
  # only what the browser talks to: the geocoder behind the server is next to it
  tc qdisc add dev lo root handle 1: prio bands 3 priomap 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
  tc qdisc add dev lo parent 1:3 handle 30: netem delay ${DELAY}ms rate ${RATE}mbit limit 5000
  for d in sport dport; do tc filter add dev lo parent 1: protocol ip u32 match ip $d 8443 0xffff flowid 1:3; done
  export TMPDIR=$(mktemp -d)
  trap "kill \$(jobs -p) 2>/dev/null; rm -r $TMPDIR" EXIT
  $S/bin/geocoder-typos2 serve --index /home/jannikh/.t3/projects/openwebmap/data/geocoder/index --listen 127.0.0.1:2322 --workers 2 > $B/log/$NAME-geocoder.txt 2>&1 &
  node $B/server.mjs 8443 ${DIST:-$B/dist} $FILES http://127.0.0.1:2322 > $B/log/$NAME-server.txt 2>&1 &
  scripts/dev/wait-http.sh http://127.0.0.1:2322/status --timeout 60 > /dev/null
  scripts/dev/wait-log.sh $B/log/$NAME-server.txt ready --timeout 30 > /dev/null
  nice node $B/run.mjs 8443 $PAIRS $B/log/$NAME.jsonl'
