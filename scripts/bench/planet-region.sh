#!/usr/bin/env bash
# Valhalla's graph of any Geofabrik extract, to measure how road networks differ around the world
# (dev-routing.yml's "extracts"). Not for serving: no lower bounds, no elevation (about 2 % of a graph).
# It doesn't use our country tables: the caller names the OSM relation of the extract's country, whose
# outline Valhalla needs for the driving side, access defaults and speeds.
#
#   scripts/bench/planet-region.sh fetch <asia/japan/kanto> <382313> <folder>
#       region.osm.pbf (checked against Geofabrik's MD5) and country.osm (the outline, from the OSM API)
#   scripts/bench/planet-region.sh build <asia/japan/kanto> <folder> <out>
#       builds with our patched Valhalla through valhalla-build/run.sh, stage by stage. <out> gets
#       graph/ (valhalla_tiles.tar.zst, …) and stats/ (<id>.json, the output of valhalla-tiles.py
#       sections, one row per stage)
#
# Env: MEMORY (limit of each build stage, default 14g), IMAGE (another Valhalla to build with). Needs Docker, zstd and python3-numpy.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

fetch() {
  local extract=$1 relation=$2 dir=$3 url sum
  url="https://download.geofabrik.de/$extract-latest.osm.pbf"
  mkdir -p "$dir"
  curl -fsSL --retry 3 --max-redirs 5 -o "$dir/region.osm.pbf" "$url"
  sum="$(curl -fsSL --retry 3 --max-redirs 5 "$url.md5" | cut -d' ' -f1)"
  echo "$sum  $dir/region.osm.pbf" | md5sum -c -
  curl -fsS --retry 3 --max-time 900 -A "OpenWebMap-data-scripts" -o "$dir/country.osm" \
    "https://api.openstreetmap.org/api/0.6/relation/$relation/full"
  grep -q "<relation id=\"$relation\"" "$dir/country.osm"
  ls -l "$dir"
}

# (with the variables of build)
admins() {
  # the extract has its provinces, but rarely the country they are in (as download.sh boundaries)
  docker run --rm -u "$me" -v "$in:/in:ro" -v "$work:/out" "$osmium" sh -ec '
    osmium tags-filter --no-progress /in/region.osm.pbf r/boundary=administrative,political -o /out/local.osm.pbf
    osmium apply-changes --no-progress /out/local.osm.pbf /in/country.osm -o /out/admin.osm.pbf' &&
    docker run --rm -u "$me" -v "$work:/osm:ro" -v "$data/valhalla:/custom_files" --entrypoint valhalla_build_admins "$image" \
      -i '{"mjolnir":{"admin":"/custom_files/admins.sqlite"}}' /osm/admin.osm.pbf >"$work/admins.log" 2>&1 ||
    { tail -n 50 "$work/admins.log" >&2; return 1; }
}

build() {
  local extract=$1 in out id image osmium data work
  in="$(realpath "$2")"
  mkdir -p "$3/graph" "$3/stats"
  out="$(realpath "$3")" id="${extract//\//-}"
  image="${IMAGE:-$("$ROOT/scripts/data/build-routing-valhalla.sh")}"
  osmium="$(docker build -q - <<'DOCKERFILE'
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends osmium-tool && rm -rf /var/lib/apt/lists/*
DOCKERFILE
)"
  data="$out/data" work="$out/work"
  mkdir -p "$data/valhalla" "$data/valhalla-elevation" "$work"
  local me
  me="$(id -u):$(id -g)"

  # Side by side, before the build that is measured
  echo "==> $(date +%T) counting objects, admins.sqlite, timezones.sqlite, default speeds"
  local jobs=() job
  docker run --rm -u "$me" -v "$in:/in:ro" -v "$work:/out" "$osmium" \
    osmium fileinfo -e -j --no-progress /in/region.osm.pbf >"$work/fileinfo.json" & jobs+=($!)
  docker run --rm -u "$me" -v "$in:/in:ro" -v "$work:/out" "$osmium" sh -ec '
    for type in node way relation; do
      osmium tags-count --no-progress -t $type /in/region.osm.pbf building highway name >/out/tags-$type.txt
    done' & jobs+=($!)
  admins & jobs+=($!)
  docker run --rm --entrypoint bash -w /tmp "$image" -c valhalla_build_timezones >"$data/valhalla/timezones.sqlite" & jobs+=($!)
  # shellcheck disable=SC2016 # (the image's variable)
  docker run --rm --entrypoint bash "$image" -c 'curl -fsSL "$default_speeds_config_url"' \
    >"$data/valhalla/default_speeds.json" & jobs+=($!)
  for job in "${jobs[@]}"; do wait "$job"; done
  python3 -I -m json.tool "$data/valhalla/default_speeds.json" >/dev/null
  [[ -s $data/valhalla/timezones.sqlite ]]
  python3 -I - "$in/country.osm" "$data/valhalla/admins.sqlite" "$work/countries.json" <<'PY'
import json, sqlite3, sys
import xml.etree.ElementTree as ET

xml, db, out = sys.argv[1:]
expected = set()
for _, obj in ET.iterparse(xml):
    if obj.tag == "relation":
        tags = {t.get("k"): t.get("v") for t in obj.findall("tag")}
        if tags.get("admin_level") == "2" and tags.get("ISO3166-1"):
            expected.add(tags["ISO3166-1"])
    if obj.tag in ("node", "way", "relation"):
        obj.clear()
rows = sqlite3.connect(db).execute(
    "select iso_code, name, drive_on_right from admins where admin_level = 2").fetchall()
print("==> countries in admins.sqlite:", rows)
if not expected or not expected <= {r[0] for r in rows}:
    sys.exit(f"no outline of {expected or 'any country'} in admins.sqlite")
json.dump([{"iso": i, "name": n, "drive_on_right": bool(r)} for i, n, r in rows], open(out, "w"))
PY

  echo "==> $(date +%T) building the graph"
  OWM_DATA="$data" OUT="$out/build" IMAGE="$image" ELEV=0 VALHALLA_EXTRACT_MOVE=1 \
    CONFIG_EXTRA='{"mjolnir":{"max_cache_size":200000000}}' \
    "$ROOT/scripts/bench/valhalla-build/run.sh" "$id" "$in/region.osm.pbf" "$(nproc)" "${MEMORY:-14g}"
  local graph="$out/build/$id"
  python3 -I "$ROOT/scripts/bench/valhalla-build/summary.py" "$graph" | tee "$out/stats/$id-stages.txt"
  python3 -I "$ROOT/scripts/bench/valhalla-tiles.py" sections "$graph/valhalla_tiles.tar" | tee "$out/stats/$id-sections.txt"
  python3 -I "$ROOT/scripts/bench/planet-region-stats.py" "$extract" "$in/region.osm.pbf" "$work" "$graph" \
    "$out/stats/$id-sections.txt" | tee "$out/stats/$id.json"

  cat >"$out/stats/LICENCE.txt" <<TXT
Made from OpenStreetMap data (the extract https://download.geofabrik.de/$extract-latest.osm.pbf).
© OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0:
https://www.openstreetmap.org/copyright, https://opendatacommons.org/licenses/odbl/1-0/
The graph (valhalla_tiles.tar) is a database derived from it, under the same licence.
Time zone borders: timezone-boundary-builder (ODbL, also from OpenStreetMap).
Built with Valhalla for measurements, not for navigation: no elevation, no lower bounds.
TXT
  cp "$out/stats/"* "$out/graph/"
  cp "$graph/valhalla.json" "$out/graph/"
  zstd -q -T0 -6 --rm "$graph/valhalla_tiles.tar" -o "$out/graph/valhalla_tiles.tar.zst"
  ls -l "$out/graph" "$out/stats"
}

case "${1:-}:$#" in
  fetch:4) fetch "$2" "$3" "$4" ;;
  build:4) build "$2" "$3" "$4" ;;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 64 ;;
esac
