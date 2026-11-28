#!/usr/bin/env bash
# Builds the packages the Android app downloads for offline use, one pair per region:
#
#   data/tiles/offline/<id>.pmtiles       the map of the region (cut from data/tiles/basemap.pmtiles)
#   data/tiles/offline/<id>.routing.tar   Valhalla's routing tiles of the region
#   data/tiles/offline/regions.json       the list the app shows, with sizes
#
#   scripts/data/build-offline.sh              # all regions of offline-regions.tsv
#   scripts/data/build-offline.sh nederland    # only these
#   REGION="koeln	Köln	6.8,50.85,7.1,51.05" scripts/data/build-offline.sh koeln   # an extra one
#
# Run it after the map and the routing graph were (re)built: routing tiles belong to one
# build of the graph, and the app replaces a region whose `built` date changed. The gateway
# serves them with the map, as /tiles/offline/ (data/tiles is its /tiles). Needs data/bin/pmtiles and python3.
set -euo pipefail
cd "$(dirname "$0")/../.."

OUT=data/tiles/offline
BASEMAP=data/tiles/basemap.pmtiles
TILES=data/valhalla/valhalla_tiles
# the map's detail offline: one zoom below the server's (MapLibre enlarges it), which
# roughly halves the download
MAP_MAXZOOM="${MAP_MAXZOOM:-14}"

[[ -s $BASEMAP ]] || { echo "no $BASEMAP: build the map first (scripts/data/download.sh)" >&2; exit 1; }
[[ -d $TILES/2 ]] || { echo "no $TILES: build the routing graph first (scripts/data/build-routing.sh)" >&2; exit 1; }
mkdir -p "$OUT"

regions=$(grep -v '^#' scripts/data/offline-regions.tsv | grep -v '^$')
[[ -n ${REGION:-} ]] && regions+=$'\n'"$REGION"

while IFS=$'\t' read -r id name bbox; do
  [[ -z $id ]] && continue
  if (($# > 0)) && [[ ! " $* " == *" $id "* ]]; then continue; fi
  echo "==> $id ($name, $bbox)"
  data/bin/pmtiles extract "$BASEMAP" "$OUT/$id.pmtiles.part" --bbox="$bbox" --maxzoom="$MAP_MAXZOOM" >/dev/null
  mv "$OUT/$id.pmtiles.part" "$OUT/$id.pmtiles"
  python3 - "$TILES" "$OUT/$id.routing.tar" "$bbox" <<'PY'
import os, sys, tarfile
tiles, out, bbox = sys.argv[1], sys.argv[2], [float(v) for v in sys.argv[3].split(",")]
west, south, east, north = bbox
# Valhalla's tile grid: 4° tiles on level 0 (motorways), 1° on level 1, 0.25° on level 2;
# a tile's id counts columns west to east, rows south to north
SIZE = {0: 4.0, 1: 1.0, 2: 0.25}
count = 0
with tarfile.open(out + ".part", "w") as tar:
    for level, size in SIZE.items():
        cols = round(360 / size)
        for row in range(int((south + 90) // size), int((north + 90) // size) + 1):
            for col in range(int((west + 180) // size), int((east + 180) // size) + 1):
                tile = f"{row * cols + col:0{9 if level == 2 else 6}d}"
                rel = f"{level}/" + "/".join(tile[i : i + 3] for i in range(0, len(tile), 3)) + ".gph"
                path = os.path.join(tiles, rel)
                if os.path.isfile(path):
                    tar.add(path, arcname=rel)
                    count += 1
os.replace(out + ".part", out)
print(f"    {count} routing tiles")
PY
done <<<"$regions"

# the list for the app: what is there, how large, and from when
python3 - "$OUT" "${REGION:-}" <<'PY'
import json, os, sys, time
out, extra = sys.argv[1], sys.argv[2]
lines = [l for l in open("scripts/data/offline-regions.tsv", encoding="utf-8").read().splitlines() if l and not l.startswith("#")]
if extra:
    lines.append(extra)
regions = []
for line in lines:
    rid, name, bbox = line.split("\t")
    pm, rt = f"{out}/{rid}.pmtiles", f"{out}/{rid}.routing.tar"
    if not (os.path.isfile(pm) and os.path.isfile(rt)):
        continue
    regions.append({
        "id": rid,
        "name": name,
        "bbox": [float(v) for v in bbox.split(",")],
        "mapBytes": os.path.getsize(pm),
        "routingBytes": os.path.getsize(rt),
        # a new build of either file is a new version of the region
        "built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(max(os.path.getmtime(pm), os.path.getmtime(rt)))),
    })
json.dump({"regions": regions}, open(f"{out}/regions.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print(f"==> {len(regions)} region(s) in {out}/regions.json")
PY
