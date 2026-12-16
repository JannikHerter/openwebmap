#!/usr/bin/env bash
# Builds the packages the Android app downloads for offline use, these files per region:
#
#   data/tiles/offline/<id>.<build>.pmtiles       the map of the region (cut from data/tiles/basemap.pmtiles)
#   data/tiles/offline/<id>.<build>.pois.pmtiles  the extra POIs of the region, the offices and
#                                                 healthcare places the basemap leaves out and the
#                                                 Overture places OSM lacks (cut from
#                                                 data/tiles/pois.pmtiles, build-overlays.sh)
#   data/tiles/offline/<id>.<build>.routing.tar   Valhalla's routing tiles of the region
#   data/tiles/offline/<id>.<build>.routing.tar.gz  the same packed (gzip members, ~42 %): what
#                                                 the app downloads and unpacks
#   data/tiles/offline/<id>.<build>.search.sqlite its search index (cut from data/geocoder/index
#                                                 by `geocoder offline`, with Wikipedia's short
#                                                 texts of its places; ADR 0014)
#   data/tiles/offline/<id>.<build>.json          what the build was cut with (name, box)
#   data/tiles/offline/regions.json               the list the app shows, with sizes and builds
#
# (Both routing files: apps up to 0.3 download the .routing.tar, newer ones the
# .routing.tar.gz, docs/android.md#offline.)
#
# The maps and the routing files are recipes, not copies (ADR 0018, scripts/data/offline-virtual.py):
# `<file>.virtual` says which bytes of the main archives make the file, and the gateway has the
# places service assemble it on request, byte for byte the file. They cost a few hundred kB and
# a second or two per region. The archives they read are hard links in data/tiles/offline/.sources
# (the routing tiles' also packed there once per graph, for the .routing.tar.gz): after the
# monthly update renamed new archives into place, they keep the old ones for the builds still
# listed, until this script lists new builds and removes them. OFFLINE_FILES=1 writes the files
# themselves instead, as before (a gateway without the places service; 2.3x the routing graph).
#
# <build> is the time of the build and a random part (20261128T130623Z3f9a1c0b: no two
# servers' builds share a name). A build's files never change: the app
# continues a download that was cut off by asking for the rest of the same file, which must
# not be another build's. Older builds are removed once the list names the new one.
#
#   scripts/data/build-offline.sh              # all regions of offline-regions.tsv
#   scripts/data/build-offline.sh nederland    # only these
#   REGION="koeln	Köln	6.8,50.85,7.1,51.05" scripts/data/build-offline.sh koeln   # an extra one
#                                              # (it stays in the list on later runs; to
#                                              # drop a region, take it out of the tsv if it
#                                              # is there and delete its <id>.*.pmtiles*, the
#                                              # map or its recipe: the next run removes the rest)
#   SEARCH_ONLY=1 scripts/data/build-offline.sh   # only a search index for each listed build
#                                              # that has none (builds from before ADR 0014):
#                                              # cut with the build's own box and added to it,
#                                              # its map and routes stay; phones that have the
#                                              # region download only the index ("Update").
#                                              # Cut from today's search index: it can know
#                                              # places the build's older map doesn't show.
#                                              # A listed index is never cut again (its name
#                                              # is the build's): a new build replaces it
#   PACK_ONLY=1 scripts/data/build-offline.sh  # only the packed routing file of each listed
#                                              # build that has none (builds from before
#                                              # them), and the list names it: the app
#                                              # downloads that from then on; nothing else
#                                              # changes. A listed one is never packed again
#
# Run it after the map and the routing graph were (re)built: routing tiles belong to one
# build of the graph, and the app replaces a region whose build changed. The gateway
# serves them with the map, as /tiles/offline/ (data/tiles is its /tiles). Needs python3,
# Docker (the geocoder's image cuts the search index), the search index
# (scripts/data/import-geocoder.sh), and the routing graph as one archive
# (data/valhalla/valhalla_tiles.tar) on the file system of data/tiles (for the hard links).
#
# The Wikipedia texts are fetched through Wikimedia's APIs, one request at a time, and kept in
# data/offline-wiki/cache.sqlite: the first build of a large region takes hours (Baden-Württemberg:
# ~43,000 tagged places, ~2 h), later builds ask only for what is new or older than 90 days.
# Wikimedia asks for a User-Agent that says how to reach the operator: set WIKI_USER_AGENT.
#
# Env: GEOCODER_IMAGE (an image with the `geocoder offline` command; default: the one in
#      infra/.env (OWM_IMAGES/geocoder:OWM_VERSION) on a box running CI's images, else built
#      from apps/geocoder as openwebmap/geocoder:local), OFFLINE_WIKI=0 (search files without texts),
#      OFFLINE_OUT (another folder than data/tiles/offline, e.g. to try it), PACK_JOBS (processes
#      that pack the routing tiles; default half the processors), OFFLINE_FILES=1 (files, not
#      recipes), VALHALLA_TILES_TAR, BASEMAP and POIS (other archives), MAP_MAXZOOM.
set -euo pipefail
cd "$(dirname "$0")/../.."

OUT="${OFFLINE_OUT:-data/tiles/offline}"
BASEMAP="${BASEMAP:-data/tiles/basemap.pmtiles}"
# (without it, as on a server whose overlays are older than it: builds without their POIs)
POIS="${POIS:-data/tiles/pois.pmtiles}"
# Valhalla's routing tiles: the archive Valhalla serves from
TILES_TAR="${VALHALLA_TILES_TAR:-data/valhalla/valhalla_tiles.tar}"
OFFLINE_FILES="${OFFLINE_FILES:-0}"
# the map's detail offline: one zoom below the server's (MapLibre enlarges it), which
# roughly halves the download
MAP_MAXZOOM="${MAP_MAXZOOM:-14}"
# the extra POIs are only in z15 (build-overlays.sh), and small: 15.8 MB for Nordrhein-Westfalen
# (2.5 MB of them OSM's, the rest the Overture places)
POIS_MAXZOOM=15

SEARCH_ONLY="${SEARCH_ONLY:-0}"
PACK_ONLY="${PACK_ONLY:-0}"
# packs a build's routing tiles beside them, at a low priority (on a serving box the live
# services come first)
pack_routing() { # id build
  nice -n 10 python3 scripts/data/pack-routing.py "$OUT/$1.$2.routing.tar" "$OUT/$1.$2.routing.tar.gz.part"
  mv "$OUT/$1.$2.routing.tar.gz.part" "$OUT/$1.$2.routing.tar.gz"
}
if [[ $PACK_ONLY != 0 ]]; then
  [[ $SEARCH_ONLY == 0 ]] || { echo "PACK_ONLY and SEARCH_ONLY: one at a time" >&2; exit 1; }
  [[ -s $OUT/regions.json ]] || { echo "no $OUT/regions.json: build the regions first" >&2; exit 1; }
  exec 9>"$OUT/.build.lock"
  flock -n 9 || { echo "another build-offline.sh is running into $OUT: waiting for it" >&2; flock 9; }
  rm -f "$OUT"/*.routing.tar.gz.part
  # each listed build (of the regions asked for) with its tar and without a packed one, that
  # never had one listed (a listed one's bytes are on phones and in their notes under its name)
  python3 - "$OUT" "$@" <<'PY' >"$OUT/.pack-only.part"
import json, os, sys
out, wanted = sys.argv[1], set(sys.argv[2:])
for r in json.load(open(f"{out}/regions.json", encoding="utf-8"))["regions"]:
    files = f"{out}/{r['id']}.{r['built']}"
    if (not wanted or r["id"] in wanted) and "routingGzBytes" not in r and os.path.isfile(f"{files}.routing.tar") and not os.path.isfile(f"{files}.routing.tar.gz"):
        print(f"{r['id']}\t{r['built']}")
PY
  while IFS=$'\t' read -r id build; do
    [[ -z $id ]] && continue
    [[ $id =~ ^[a-z0-9][a-z0-9-]{0,63}$ && $build =~ ^[0-9A-Za-z]+$ ]] || { echo "not a region build: $id.$build" >&2; exit 1; }
    echo "==> $id, packed routing tiles for build $build"
    pack_routing "$id" "$build"
  done <"$OUT/.pack-only.part"
  rm -f "$OUT/.pack-only.part"
  # the list as it was, with the packed files there are (one that is gone: the tar again)
  python3 - "$OUT" <<'PY'
import json, os, sys
out = sys.argv[1]
listed = json.load(open(f"{out}/regions.json", encoding="utf-8"))
def fsize(path):
    # a file, or its recipe (offline-virtual.py: the size is in its first line)
    if os.path.isfile(path):
        return os.path.getsize(path)
    if os.path.isfile(path + ".virtual"):
        with open(path + ".virtual", "rb") as f:
            return json.loads(f.readline())["size"]
    return None
for r in listed["regions"]:
    gz = fsize(f"{out}/{r['id']}.{r['built']}.routing.tar.gz")
    if gz is not None:
        r["routingGzBytes"] = gz
    else:
        r.pop("routingGzBytes", None)
tmp = f"{out}/regions.json.part"
json.dump(listed, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
os.replace(tmp, f"{out}/regions.json")
print(f"==> {sum('routingGzBytes' in r for r in listed['regions'])} of {len(listed['regions'])} region(s) with packed routing tiles in {out}/regions.json")
PY
  exit 0
fi
if [[ $SEARCH_ONLY == 0 ]]; then
  [[ -s $BASEMAP ]] || { echo "no $BASEMAP: build the map first (scripts/data/download.sh)" >&2; exit 1; }
  [[ -s $TILES_TAR ]] || { echo "no $TILES_TAR: build the routing graph first (scripts/data/build-routing.sh)" >&2; exit 1; }
fi
[[ -s data/geocoder/index/meta.json ]] || { echo "no data/geocoder/index: build the search index first (scripts/data/import-geocoder.sh)" >&2; exit 1; }
# the tool that cuts the search index, unless one is given: on a box running CI's images
# (infra/.env: OWM_IMAGES, OWM_VERSION) the geocoder image it serves with, as compose picks it;
# otherwise the geocoder of this checkout (cached by Docker)
if [[ -z ${GEOCODER_IMAGE:-} && -f infra/.env ]]; then
  images="$(sed -n 's/^OWM_IMAGES=//p' infra/.env | tail -n 1 | tr -d "\"'")"
  version="$(sed -n 's/^OWM_VERSION=//p' infra/.env | tail -n 1 | tr -d "\"'")"
  [[ -n $images && -n $version ]] && GEOCODER_IMAGE="$images/geocoder:$version"
fi
if [[ -z ${GEOCODER_IMAGE:-} ]]; then
  GEOCODER_IMAGE=openwebmap/geocoder:local
  docker build -q -t "$GEOCODER_IMAGE" -f infra/geocoder/Dockerfile apps/geocoder >/dev/null
fi
mkdir -p "$OUT"
# one build at a time into this folder: another's cleanup must not take this one's new files
exec 9>"$OUT/.build.lock"
flock -n 9 || { echo "another build-offline.sh is running into $OUT: waiting for it" >&2; flock 9; }
# what a run cut short left half written (no other run is writing now; a search-only run
# writes only search indexes)
if [[ $SEARCH_ONLY == 0 ]]; then
  rm -f "$OUT"/*.part "$OUT"/.sources/*.part
else
  rm -f "$OUT"/*.search.sqlite.part
fi

# the search index of a region's build: cut from the geocoder's, then the texts of its places added
cut_search() { # id build bbox
  # a low CPU weight: on a serving box the live services come first (only when CPU is short)
  docker run --rm --cpu-shares 256 --user "$(id -u):$(id -g)" -v "$PWD/data/geocoder/index:/index:ro" -v "$(realpath "$OUT"):/out" \
    "$GEOCODER_IMAGE" offline --index /index --bbox "$3" --region "$1" --out "/out/$1.$2.search.sqlite.part"
  if [[ ${OFFLINE_WIKI:-1} != 0 ]]; then
    python3 scripts/data/offline-wiki-texts.py "$OUT/$1.$2.search.sqlite.part"
  fi
  mv "$OUT/$1.$2.search.sqlite.part" "$OUT/$1.$2.search.sqlite"
}

regions=$(grep -v '^#' scripts/data/offline-regions.tsv | grep -v '^$')
if [[ -n ${REGION:-} ]]; then
  # one entry per region: a second one of an id would be built and listed twice
  if awk -F'\t' -v id="${REGION%%$'\t'*}" '$1 == id { found = 1 } END { exit !found }' <<<"$regions"; then
    echo "REGION: ${REGION%%$'\t'*} is in scripts/data/offline-regions.tsv already (build it by its id)" >&2
    exit 1
  fi
  regions+=$'\n'"$REGION"
fi

if [[ $SEARCH_ONLY != 0 ]]; then
  # each listed build (of the regions asked for) without its index, with the box it was cut with
  python3 - "$OUT" "$@" <<'PY' >"$OUT/.search-only.part"
import json, os, sys
out, wanted = sys.argv[1], set(sys.argv[2:])
try:
    listed = json.load(open(f"{out}/regions.json", encoding="utf-8"))["regions"]
except (OSError, ValueError, KeyError):
    sys.exit(f"no {out}/regions.json: build the regions first")
for r in listed:
    if wanted and r["id"] not in wanted:
        continue
    if os.path.isfile(f"{out}/{r['id']}.{r['built']}.search.sqlite"):
        continue
    # one the list advertised once is never cut again under its name: a phone resumes a cut-off
    # download with the rest of the same file, and one that has it would never get the new one
    if "searchBytes" in r:
        print(f"{r['id']}: its listed search index of build {r['built']} is gone; build the region anew", file=sys.stderr)
        continue
    try:
        bbox = json.load(open(f"{out}/{r['id']}.{r['built']}.json", encoding="utf-8"))["bbox"]
    except (OSError, ValueError, KeyError):
        bbox = r["bbox"]
    print("\t".join([r["id"], r["built"], ",".join(str(v) for v in bbox)]))
PY
  while IFS=$'\t' read -r id build bbox; do
    [[ -z $id ]] && continue
    [[ $id =~ ^[a-z0-9][a-z0-9-]{0,63}$ && $build =~ ^[0-9A-Za-z]+$ ]] || { echo "not a region build: $id.$build" >&2; exit 1; }
    echo "==> $id ($bbox), search index for build $build"
    cut_search "$id" "$build" "$bbox"
  done <"$OUT/.search-only.part"
  rm -f "$OUT/.search-only.part"
  # the list as it was, its builds' indexes added: no other build is published and nothing is
  # removed (a newer build on disk that a run cut short never listed stays unlisted)
  python3 - "$OUT" <<'PY'
import json, os, sqlite3, sys
out = sys.argv[1]
listed = json.load(open(f"{out}/regions.json", encoding="utf-8"))
added, gone, changed = 0, [], []
def fmt(se):
    # (a file that is no index: of no format, so changed; an index has the tables the app reads,
    # as RegionIndex.kt TABLES checks: one that lacks one would be downloaded and refused)
    try:
        db = sqlite3.connect(f"file:{se}?mode=ro", uri=True)
        try:
            f = int(db.execute("SELECT v FROM meta WHERE k = 'format'").fetchone()[0])
            for table, columns in [("rec", "i, z"), ("doc", "b, z"), ("hn", "b, z"), ("part", "id, j"), ("pc", "id, s"),
                                   ("nw", "w, k, n, p"), ("npx", "w, k, p"), ("cw", "w, k, n, p"), ("cpx", "w, k, n, p"),
                                   ("wl", "b, z"), ("rev", "c, d, s"), ("tri", "t, p")]:
                db.execute(f"SELECT {columns} FROM {table} LIMIT 0")
            return f
        finally:
            db.close()
    except (sqlite3.Error, TypeError, ValueError):
        return None
for r in listed["regions"]:
    se = f"{out}/{r['id']}.{r['built']}.search.sqlite"
    if "searchBytes" in r and not os.path.isfile(se):
        gone.append(r["id"])
    elif "searchBytes" in r and (os.path.getsize(se) != r["searchBytes"] or fmt(se) != r.get("searchFormat")):
        # another file under a listed name: a phone resuming its download would join the two
        changed.append(r["id"])
    if os.path.isfile(se) and "searchBytes" not in r:
        f = fmt(se)
        if f is None:
            # no index: not listed
            changed.append(r["id"])
            continue
        r["searchBytes"], r["searchFormat"] = os.path.getsize(se), f
        added += 1
tmp = f"{out}/regions.json.part"
json.dump(listed, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
os.replace(tmp, f"{out}/regions.json")
print(f"==> {added} search index(es) added to {out}/regions.json")
# a listed index that is gone: every download of its region fails until it is built anew
if gone or changed:
    sys.exit("listed search indexes missing or changed (build these regions anew): " + " ".join(gone + changed))
PY
  exit 0
fi

# the main archives the builds are cut from, linked (named after their size and time: the
# same link for the same archive), and the routing tiles packed once beside theirs
ROUTING_SRC=$(OFFLINE_FILES=$OFFLINE_FILES python3 scripts/data/offline-virtual.py source "$TILES_TAR" "$OUT/.sources" routing)
MAP_SRC=$(OFFLINE_FILES=$OFFLINE_FILES python3 scripts/data/offline-virtual.py source "$BASEMAP" "$OUT/.sources" map)
POIS_SRC=""
[[ -s $POIS ]] && POIS_SRC=$(OFFLINE_FILES=$OFFLINE_FILES python3 scripts/data/offline-virtual.py source "$POIS" "$OUT/.sources" pois)
# (files, not recipes: each region's tar is packed by itself below, as before the recipes;
# packing the whole graph first would cost one region's build its 2.9 GB and 15 minutes)
if [[ $OFFLINE_FILES == 0 ]] && [[ ! -s $ROUTING_SRC.packed || ! -s $ROUTING_SRC.packed.idx ]]; then
  echo "==> packing the routing tiles of $(basename "$ROUTING_SRC") once for all regions"
  nice -n 10 python3 scripts/data/offline-virtual.py store "$ROUTING_SRC"
fi
export ROUTING_SRC MAP_SRC POIS_SRC

while IFS=$'\t' read -r id name bbox; do
  [[ -z $id ]] && continue
  if (($# > 0)) && [[ ! " $* " == *" $id "* ]]; then continue; fi
  [[ $id =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] || { echo "not a region id: $id" >&2; exit 1; }
  # the time and a random part: two servers' builds of one second are never of one name (the
  # app takes files of the name it is downloading as that build's)
  build=$(date -u +%Y%m%dT%H%M%SZ)$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
  echo "==> $id ($name, $bbox), build $build"
  # the routing tiles first (as recipes, see above): the build counts once its map is there
  files="$OUT/$id.$build"
  python3 scripts/data/offline-virtual.py routing "$ROUTING_SRC" "$bbox" "$files.routing.tar.virtual"
  [[ $OFFLINE_FILES != 0 ]] || python3 scripts/data/offline-virtual.py packed "$ROUTING_SRC" "$files.routing.tar.virtual" "$files.routing.tar.gz.virtual"
  cut_search "$id" "$build" "$bbox"
  [[ -z $POIS_SRC ]] || python3 scripts/data/offline-virtual.py map "$POIS_SRC" "$bbox" "$POIS_MAXZOOM" "$files.pois.pmtiles.virtual"
  python3 scripts/data/offline-virtual.py map "$MAP_SRC" "$bbox" "$MAP_MAXZOOM" "$files.pmtiles.virtual.part"
  if [[ $OFFLINE_FILES != 0 ]]; then
    if [[ -n $POIS_SRC ]]; then
      nice -n 10 python3 scripts/data/offline-virtual.py write "$files.pois.pmtiles.virtual" "$files.pois.pmtiles"
      rm "$files.pois.pmtiles.virtual"
    fi
    # the files themselves, out of the recipes (the map still as .part: see below)
    nice -n 10 python3 scripts/data/offline-virtual.py write "$files.routing.tar.virtual" "$files.routing.tar"
    rm "$files.routing.tar.virtual"
    pack_routing "$id" "$build"
    nice -n 10 python3 scripts/data/offline-virtual.py write "$files.pmtiles.virtual.part" "$files.pmtiles.part"
    rm "$files.pmtiles.virtual.part"
  fi
  # what this build was cut with, beside it: the list takes the box from here, never from a
  # line of offline-regions.tsv edited since
  python3 -c 'import json,sys; json.dump({"name": sys.argv[1], "bbox": [float(v) for v in sys.argv[2].split(",")]}, open(sys.argv[3], "w", encoding="utf-8"), ensure_ascii=False)' \
    "$name" "$bbox" "$OUT/$id.$build.json"
  if [[ $OFFLINE_FILES != 0 ]]; then
    mv "$files.pmtiles.part" "$files.pmtiles"
  else
    mv "$files.pmtiles.virtual.part" "$files.pmtiles.virtual"
  fi
done <<<"$regions"

# the list for the app: the newest complete build of each region, how large, and from when;
# then away with the builds it no longer names
# (the archives of this run stay linked, also when no build was made of them; with
# OFFLINE_FILES=1 nothing needs them)
keep_sources=("$ROUTING_SRC" "$MAP_SRC" ${POIS_SRC:+"$POIS_SRC"})
[[ $OFFLINE_FILES == 0 ]] || keep_sources=()
python3 - "$OUT" "${REGION:-}" "${keep_sources[@]}" <<'PY'
import glob, json, os, re, sqlite3, sys
out, extra, sources_now = sys.argv[1], sys.argv[2], sys.argv[3:]
def fsize(path):
    # a file, or its recipe (offline-virtual.py: the size is in its first line)
    if os.path.isfile(path):
        return os.path.getsize(path)
    if os.path.isfile(path + ".virtual"):
        with open(path + ".virtual", "rb") as f:
            return json.loads(f.readline())["size"]
    return None
lines = [l for l in open("scripts/data/offline-regions.tsv", encoding="utf-8").read().splitlines() if l and not l.startswith("#")]
if extra:
    lines.append(extra)
# a region built with REGION=… on an earlier run stays in the list as long as its files do
try:
    before = json.load(open(f"{out}/regions.json", encoding="utf-8"))["regions"]
except (OSError, ValueError, KeyError):
    before = []
named = {line.split("\t")[0] for line in lines}
# what the list said of each build: a build's box and name are those it was cut with, also
# when offline-regions.tsv has been edited since (only a new build takes the new box)
said = {(r["id"], r["built"]): r for r in before}
lines += ["\t".join([r["id"], r["name"], ",".join(str(v) for v in r["bbox"])]) for r in before if r["id"] not in named]
regions, keep, gone = [], {"regions.json"}, []
def fmt(se):
    # (a file that is no index: of no format, so changed; an index has the tables the app reads,
    # as RegionIndex.kt TABLES checks: one that lacks one would be downloaded and refused)
    try:
        db = sqlite3.connect(f"file:{se}?mode=ro", uri=True)
        try:
            f = int(db.execute("SELECT v FROM meta WHERE k = 'format'").fetchone()[0])
            for table, columns in [("rec", "i, z"), ("doc", "b, z"), ("hn", "b, z"), ("part", "id, j"), ("pc", "id, s"),
                                   ("nw", "w, k, n, p"), ("npx", "w, k, p"), ("cw", "w, k, n, p"), ("cpx", "w, k, n, p"),
                                   ("wl", "b, z"), ("rev", "c, d, s"), ("tri", "t, p")]:
                db.execute(f"SELECT {columns} FROM {table} LIMIT 0")
            return f
        finally:
            db.close()
    except (sqlite3.Error, TypeError, ValueError):
        return None
for line in lines:
    rid, name, bbox = line.split("\t")
    builds = sorted(
        {
            m.group(1)
            for m in (re.fullmatch(re.escape(rid) + r"\.([0-9A-Za-z]+)\.pmtiles(\.virtual)?", os.path.basename(p)) for p in glob.glob(f"{out}/{rid}.*.pmtiles*"))
            if m and fsize(f"{out}/{rid}.{m.group(1)}.routing.tar") is not None
        }
    )
    # the newest build that says what it was cut with (its own record, or an earlier list's
    # entry of it); one without either (of a run cut short) is not published
    def cut_with(build):
        try:
            meta = json.load(open(f"{out}/{rid}.{build}.json", encoding="utf-8"))
            return {"name": meta["name"], "bbox": meta["bbox"]}
        except (OSError, ValueError, KeyError):
            return said.get((rid, build))
    known = [(b, cut_with(b)) for b in builds]
    known = [(b, m) for b, m in known if m]
    if not known:
        continue
    build, meta = known[-1]
    pm, rt, se = f"{out}/{rid}.{build}.pmtiles", f"{out}/{rid}.{build}.routing.tar", f"{out}/{rid}.{build}.search.sqlite"
    po = f"{out}/{rid}.{build}.pois.pmtiles"
    for f in (pm, po, rt, rt + ".gz"):
        keep |= {os.path.basename(f), os.path.basename(f) + ".virtual"}
    keep |= {os.path.basename(se), f"{rid}.{build}.json"}
    entry = {
        "id": rid,
        "name": meta["name"],
        "bbox": meta["bbox"],
        "mapBytes": fsize(pm),
        "routingBytes": fsize(rt),
        "built": build,
    }
    # its extra POIs (a build from before them, or of a server without them, has none)
    if fsize(po) is not None:
        entry["poisBytes"] = fsize(po)
    # its routing tiles packed (a build from before them has none: the app downloads the tar)
    if fsize(rt + ".gz") is not None:
        entry["routingGzBytes"] = fsize(rt + ".gz")
    # its search index (a build from before them has none): the app downloads it when it reads its format
    earlier = said.get((rid, build), {})
    if "searchBytes" in earlier and (not os.path.isfile(se) or os.path.getsize(se) != earlier["searchBytes"] or fmt(se) != earlier.get("searchFormat")):
        # listed once, gone or another file now: still listed as it was (a listed file never
        # changes under its name, see SEARCH_ONLY), and this run fails until the region is
        # built anew
        entry["searchBytes"], entry["searchFormat"] = earlier["searchBytes"], earlier["searchFormat"]
        gone.append(rid)
    elif os.path.isfile(se):
        f = fmt(se)
        if f is None:
            # no index: the build without one, and this run fails
            gone.append(rid)
        else:
            entry["searchBytes"], entry["searchFormat"] = os.path.getsize(se), f
    regions.append(entry)
tmp = f"{out}/regions.json.part"
json.dump({"regions": regions}, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
os.replace(tmp, f"{out}/regions.json")
removed = 0
ours = re.compile(r"[a-z0-9][a-z0-9-]*(\.[0-9A-Za-z]+)?\.(pmtiles|pois\.pmtiles|routing\.tar|routing\.tar\.gz|search\.sqlite|json)(\.virtual)?")
for path in glob.glob(f"{out}/*"):
    name = os.path.basename(path)
    if os.path.isfile(path) and ours.fullmatch(name) and name not in keep:
        os.remove(path)
        removed += 1
# the main archives no listed build is cut from any more (an older graph or map, kept for the
# builds of before: they go now, and their space with them); those of this run stay
used = {os.path.abspath(p) for p in sources_now}
for name in keep:
    if name.endswith(".virtual") and os.path.isfile(f"{out}/{name}"):
        with open(f"{out}/{name}", "rb") as f:
            used |= {os.path.abspath(os.path.join(out, s["path"])) for s in json.loads(f.readline())["sources"]}
# (a store is the tar's name and .packed, with its index beside it)
used |= {p + ".packed" for p in used} | {p + ".packed.idx" for p in used} | {p + ".idx" for p in used}
for path in glob.glob(f"{out}/.sources/*"):
    if os.path.abspath(path) not in used:
        os.remove(path)
        removed += 1
print(f"==> {len(regions)} region(s) in {out}/regions.json" + (f", {removed} older file(s) removed" if removed else ""))
if gone:
    sys.exit("listed search indexes missing or changed (build these regions anew): " + " ".join(gone))
PY
