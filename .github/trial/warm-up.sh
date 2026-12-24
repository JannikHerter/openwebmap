#!/usr/bin/env bash
# warm-up.sh <valhalla's container> [levels] [road] [route]: what a first long drive waits for, read at once.
#   levels  the graph's upper levels (motorways, main roads): the start of valhalla_tiles.tar
#   road    the lower bounds for cars and trucks
#   route   one long drive: Valhalla opens the bounds, and looks at every tile's header for that
# Read inside the container, so that the pages count against its limit and not the machine's.
set -euo pipefail
box=$1; shift
readers=${READERS:-8}
read_blocks() { # <file> <MB, rounded up to 4>
  docker exec "$box" bash -c 'seq 0 $((($2 + 3) / 4 - 1)) | xargs -P '"$readers"' -I{} dd if="$1" of=/dev/null bs=4M skip={} count=1 status=none' - "$1" "$2"
}
for what in "$@"; do
  t0=$EPOCHREALTIME
  case $what in
    levels)
      end="$(python3 -I - data/valhalla/valhalla_tiles.tar <<'PY'
import struct, sys, tarfile
with open(sys.argv[1], "rb") as f:
    head = tarfile.TarInfo.frombuf(f.read(512), "utf-8", "replace")
    print(max(a + n for a, tile, n in struct.iter_unpack("<QLL", f.read(head.size)) if tile & 7 < 2) // 1000000 + 1)
PY
)"
      read_blocks /custom_files/valhalla_tiles.tar "$end" ;;
    road) read_blocks /custom_files/lower-bounds/road.bounds "$(($(stat -Lc %s data/valhalla/lower-bounds/road.bounds) / 1000000 + 1))" ;;
    route)
      curl -fsS -m 120 -o /dev/null http://127.0.0.1:8002/route -d '{"costing":"auto","locations":[{"lat":48.8566,"lon":2.3522},{"lat":48.2082,"lon":16.3738}]}' ;;
  esac
  awk -v a="$t0" -v b="$EPOCHREALTIME" -v w="$what" 'BEGIN { printf "warm-up, %s: %.1f s\n", w, b - a }'
done
