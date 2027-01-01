#!/usr/bin/env bash
# Builds the public transport routing data (MOTIS 2) from the GTFS feeds downloaded by
# scripts/data/download-transit.sh, then swaps it in for the `motis` service.
#
# MOTIS gets no street graph of its own: walks and shared vehicles to and from the stops come
# from the `transit` service (apps/transit, Valhalla; docs/data-sources/transit.md#streets).
# This also writes the shared-vehicle and realtime feed lists for that service
# (gbfs-feeds.json, gtfsrt-feeds.json: MOTIS fetches the realtime feeds from it).
# TRANSIT_STREET_GRAPH=1 builds the old way instead (MOTIS' own street graph from
# data/valhalla/region.osm.pbf, GBFS in MOTIS; then route /v6/plan to MOTIS, see hosting.md).
#
#   scripts/data/import-transit.sh          build + swap (+ restart motis/transit if they run)
#   scripts/data/import-transit.sh build    only build into data/transit/build
#   scripts/data/import-transit.sh swap     only swap a finished build in (checked with a
#                                           plan, put back if that fails: swap-staged.sh)
#   scripts/data/import-transit.sh walks    only ask Valhalla for the walks between stops the
#                                           last import lacked, for the next one
#   scripts/data/import-transit.sh osr      only MOTIS' street graph (TRANSIT_STREET_GRAPH=1)
#
# Resumable: MOTIS remembers which import steps are done (hashes of their inputs in
# data/transit/build/data/meta), so re-running after a crash only redoes what changed. The
# timetable takes ~1 min (plus ~10 min for the street graph with TRANSIT_STREET_GRAPH=1).
#
# One feed's broken file doesn't stop the day: when MOTIS (or the unpacking) fails on a feed,
# its file of the last import comes back, or the feed is left out, and the import runs again
# (transit-feeds.py broken). Only a `required` feed without an older file stops it.
#
# Environment:
#   TRANSIT_IMPORT_MEM  memory limit of the import container (default 11g, + 12g swap);
#                       none: no limit, only for a machine with nothing else on it
#   TRANSIT_MAX_BROKEN  give up after this many feeds that break the import (default 10)
#   TRANSIT_RT=0        leave realtime (GTFS-RT) feeds out of the config
#   TRANSIT_RT_RELAY=0  MOTIS fetches the realtime feeds itself instead of from the transit
#                       service (always so with TRANSIT_STREET_GRAPH=1, which stops it)
#   TRANSIT_RT_RELAY_URL  the transit service as MOTIS reaches it (default
#                       http://transit:8096, the compose service)
#   TRANSIT_DAYS        days of timetable to import, from today (default 60)
#   TRANSIT_FEED_WINDOW=0  import every trip of the feeds, also those that run on none of
#                       these days (default: left out before the import, see prepare_feed)
#   TRANSIT_WALKS_URL   the Valhalla that knows the walks between stops (default
#                       http://localhost:8002; empty: don't ask)
#   TRANSIT_WALKS_MINUTES  how long to ask it at most (default 20)
#   TRANSIT_IMPORT_CONTAINER  the import container's name (default owm-transit-import)
#   TRANSIT_STREET_GRAPH=1  MOTIS with its own street graph and GBFS (the setup before
#                       apps/transit; ~5.5 GB more RAM for the motis service: 7 GB limit;
#                       stop the transit service then, gbfs-feeds.json is written empty)
#   MOTIS_IMAGE         MOTIS image: the shell variable, else MOTIS_IMAGE= in infra/.env (what
#                       compose uses for the motis service), else the upstream release
#                       (patched build: build-transit-motis.sh; only that one adds walks
#                       between stops)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$ROOT/data"
T="$DATA/transit"
source "$ROOT/scripts/data/transit-feeds.sh"
# same image as the motis service: compose interpolates MOTIS_IMAGE from the shell or
# infra/.env (not the repo-root .env)
if [[ -z ${MOTIS_IMAGE:-} && -f "$ROOT/infra/.env" ]]; then
  MOTIS_IMAGE="$(sed -n 's/^MOTIS_IMAGE=//p' "$ROOT/infra/.env" | tail -n 1 | tr -d "\"'")"
fi
MOTIS_IMAGE="${MOTIS_IMAGE:-ghcr.io/motis-project/motis:2.11.4}"
REGION_OSM="$DATA/valhalla/region.osm.pbf"
# street network for MOTIS: region.osm.pbf without duplicates and reduced to what walking
# to/from stops needs (see prepare_osm)
OSM="$T/osm/transit.osm.pbf"
MEM="${TRANSIT_IMPORT_MEM:-11g}"
# the timer's runs use their own name, so its stop cleanup only removes its own container
IMPORT_NAME="${TRANSIT_IMPORT_CONTAINER:-owm-transit-import}"
STREET_GRAPH="${TRANSIT_STREET_GRAPH:-0}"
# MOTIS fetches the realtime feeds from the transit service, which asks each publisher one
# feed at a time (apps/transit/src/realtime.ts): OpenOV refuses MOTIS' three requests at once
RT_RELAY=1
if [[ "${TRANSIT_RT_RELAY:-1}" == 0 || $STREET_GRAPH == 1 ]]; then RT_RELAY=0; fi
# the datasets the last write_config named (write_rt_feeds relays realtime only for those)
CONFIG_DATASETS=()
RT_RELAY_URL="${TRANSIT_RT_RELAY_URL:-http://transit:8096}"
# the walks between stops that are known, and the pairs the last import lacked
# (transit-walks.py, docs/data-sources/transit.md#walks-between-stops)
WALKS="$T/walks.txt"
WALKS_WANTED="$T/build/walks-wanted.txt"
STATION_WAYS="$T/build/station-ways.txt"
# OSM's entrances of metro stations, for the metros without times of their own
ENTRANCES="$DATA/tiles/subway-entrances.json"
what="${1:-all}"

mkdir -p "$T/build" "$T/feeds" "$DATA/logs"
source "$ROOT/scripts/data/transit-lock.sh"
transit_lock "$T" 7200 || exit 1
if [[ $STREET_GRAPH == 1 ]]; then mkdir -p "$T/osm"; fi

write_gbfs() { # the gbfs: section (TRANSIT_GBFS_FEEDS), empty when there are none
  [[ $STREET_GRAPH == 1 && ${#TRANSIT_GBFS_FEEDS[@]} -gt 0 && "${TRANSIT_GBFS:-1}" != 0 ]] || return 0
  echo "gbfs:"
  echo "  update_interval: 60"
  echo "  http_timeout: 30"
  echo "  feeds:"
  local line id url
  for line in "${TRANSIT_GBFS_FEEDS[@]}"; do
    IFS='|' read -r id url _ <<<"$line"
    echo "    $id:"
    echo "      url: $url"
  done
}

# The shared-vehicle feeds for the transit service (apps/transit polls them), with whom to credit.
# Empty when MOTIS polls them itself (TRANSIT_STREET_GRAPH=1): never poll a feed twice. Those that
# need a header are in a file of their own (sharing-feeds.py says why).
write_gbfs_feeds() { # folder
  if [[ "${TRANSIT_GBFS:-1}" == 0 || $STREET_GRAPH == 1 ]]; then
    echo "[]" | tee "$1/gbfs-feeds.json" >"$1/gbfs-header-feeds.json"
    return
  fi
  python3 -I "$ROOT/scripts/data/sharing-feeds.py" json >"$1/gbfs-feeds.json"
  python3 -I "$ROOT/scripts/data/sharing-feeds.py" json-header >"$1/gbfs-header-feeds.json"
}

# The realtime feeds the transit service relays to MOTIS: [{id, url}], ids "<feed>-<n>" as
# in the MOTIS config (write_config). Empty when MOTIS fetches them itself. And next to it the
# publishers with a gap of their own between two requests (gtfsrt-hosts.json: {host: seconds}).
write_rt_feeds() { # file
  local out=$1
  printf '%s\n' "${TRANSIT_RT_FEEDS[@]}" | python3 -I -c '
import json, sys, urllib.parse
gaps = {}
for l in sys.stdin:
    _, url, gap, *_ = [*l.rstrip("\n").split("|"), "", ""]
    if gap:
        gaps[urllib.parse.urlparse(url).netloc] = float(gap) if "." in gap else int(gap)
json.dump(gaps, sys.stdout, indent=1)
print()' >"${out%/*}/gtfsrt-hosts.json"
  if [[ "${TRANSIT_RT:-1}" == 0 || $RT_RELAY == 0 ]]; then
    echo "[]" >"$out"
    return
  fi
  # only those of the datasets the MOTIS config named (write_config leaves out a feed not
  # downloaded; a fetch may add one since): the publishers aren't asked for realtime MOTIS
  # can't use
  local lines=() l
  for l in "${TRANSIT_RT_FEEDS[@]}"; do
    [[ " ${CONFIG_DATASETS[*]} " == *" ${l%%|*} "* ]] && lines+=("$l")
  done
  printf '%s\n' "${lines[@]}" | python3 -I -c '
import json, sys
feeds, n = [], {}
for l in sys.stdin:
    if not l.strip():
        continue
    tag, url, gap, adapter, *_ = [*l.rstrip("\n").split("|"), "", ""]
    n[tag] = n.get(tag, 0) + 1
    feeds.append({"id": f"{tag}-{n[tag]}", "url": url})
    if adapter:
        feeds[-1]["adapter"] = adapter
json.dump(feeds, sys.stdout, ensure_ascii=False, indent=1)
print()' >"$out"
}

# Each feed is imported from a folder that scripts/data/transit-prepare-feed.py unpacks from
# its zip (data/transit/build/feeds/<id>/), not from the zip: MOTIS reads every file of a zip
# into its heap (DELFI's stop_times.txt alone is 4.5 GB), a folder's files it maps (page
# cache the kernel can drop). The folder only has the trips that run in the imported days,
# and long-distance trains coded as plain rail get their class (NS International's ICE,
# Eurostar …, CFL's TGV: "local and regional transport only" kept them otherwise).
# docs/data-sources/transit.md#import-memory. Leaves the path to import in <folder>.path (the
# zip itself if the feed can't be unpacked: that import needs more memory, but works). Fails when
# a feed with stay-seated transfers can't be unpacked: from the zip MOTIS gets the groups it
# can't unroll too (the Swiss feed: an hour and 10 GB instead of a minute). Likewise one with
# options of its own (TRANSIT_PREPARE), but for --same-trips, which only makes it smaller. Then the feed counts as broken (prepare_feeds). Returns 28 (ENOSPC)
# when the disk is full.
FIRST_DAY="$(date -u +%F)"
# Whether a feed's zip has stay-seated transfers (transfer_type 4 in transfers.txt).
seated_transfers() { # zip
  python3 -I - "$1" <<'PY'
import csv, io, sys, zipfile
try:
    with zipfile.ZipFile(sys.argv[1]) as z, z.open("transfers.txt") as f:
        # (a byte it can't read doesn't end the search: that would import the zip)
        rows = csv.reader(io.TextIOWrapper(f, encoding="utf-8-sig", errors="replace"))
        head = [h.strip() for h in next(rows, [])]
        ty = head.index("transfer_type") if "transfer_type" in head else -1
        seated = lambda v: v.isascii() and v.isdigit() and int(v) == 4  # "04" too, as MOTIS
        sys.exit(0 if ty >= 0 and any(len(r) > ty and seated(r[ty].strip()) for r in rows) else 1)
except (KeyError, OSError, zipfile.BadZipFile, UnicodeDecodeError, csv.Error):
    # no transfers.txt (none to fear), or one this can't read: imported from the zip, as before
    sys.exit(1)
PY
}
DAYS="${TRANSIT_DAYS:-60}"
prepare_feed() { # feed id
  local id=$1 src="$T/feeds/$1.gtfs.zip" out="$T/build/feeds/$1" stamp
  mkdir -p "$T/build/feeds"
  # (copies from before the folders)
  rm -f "$T/build/feeds/$id.gtfs.zip" "$T/build/feeds/$id.gtfs.zip.from" "$T/build/feeds/$id.gtfs.zip.part"
  # which download, script and window the folder was made from (a crashed import's rerun
  # on the same day reuses it)
  stamp="$(stat -c '%s %Y' "$src") $(sha1sum <"$ROOT/scripts/data/transit-prepare-feed.py" | cut -c1-12)"
  if [[ ${TRANSIT_FEED_WINDOW:-1} != 0 ]]; then stamp+=" $FIRST_DAY $DAYS"; fi
  local options=(--first-day "$FIRST_DAY" --days "$DAYS") own=() must=0 line rest rc=0
  if [[ ${TRANSIT_FEED_WINDOW:-1} == 0 ]]; then options=(); fi
  for line in "${TRANSIT_PREPARE[@]}"; do
    rest="${line#*|}"
    if [[ ${line%%|*} == "$id" ]]; then
      own+=("${rest%%|*}" "${rest#*|}")
      # (only makes the import smaller)
      if [[ ${rest%%|*} != --same-trips ]]; then must=1; fi
    fi
    if [[ $line == "$id|--not-in|"* ]]; then stamp+=" $(stat -c '%s %Y' "${rest#*|}" 2>/dev/null || true)"; fi
  done
  stamp+="${own[*]}"
  echo "/transit/build/feeds/$id" >"$out.path"
  if [[ -d $out && -f "$out.from" && "$(cat "$out.from")" == "$stamp" ]]; then return; fi
  rm -rf "$out" "$out.from" "$out.misplaced" "$out.one-night"
  python3 -I "$ROOT/scripts/data/transit-prepare-feed.py" "$src" "$out" "${options[@]}" "${own[@]}" >&2 || rc=$?
  if [[ $rc == 0 ]]; then
    # (for the report: the publisher can put these right)
    sed -n "s/^ *\(.* stops in a wrong place: \)/- **$id**: \1/p" "$out.log" >"$out.misplaced" || true
    sed -n "s/^ *\(.* that also run in the service day before: \)/- **$id**: \1/p" "$out.log" >"$out.one-night" || true
    echo "$stamp" >"$out.from"
  elif [[ $rc == 28 ]]; then
    return 28
  elif [[ $must == 1 ]] || seated_transfers "$src"; then
    echo "    could not unpack $id, and it must not be imported from the zip (stay-seated transfers, or options of its own)" >&2
    return 1
  else
    echo "    could not unpack $id: imported from the zip as it is" >&2
    # (on the import workflow's page too: from the zip the import needs more memory)
    if [[ -n ${GITHUB_ACTIONS:-} ]]; then
      echo "::warning::timetable feed $id could not be unpacked: imported from the zip" >&2
    fi
    echo "/transit/feeds/$id.gtfs.zip" >"$out.path"
  fi
}

# Unpacks the feeds, as many at once as there are cores (a core each, and memory: 3.4 GB for Germany, 2 GB for Finland), each
# with its log in one piece. A feed that fails is broken (transit-feeds.py): its older file is
# unpacked instead, or it is left out. Fails when a required one can't be replaced, or when
# the disk is full.
prepare_feeds() {
  local line id ids=() again=()
  for line in "${TRANSIT_FEEDS[@]}"; do
    id="${line%%|*}"
    if [[ -s "$T/feeds/$id.gtfs.zip" ]]; then ids+=("$id"); else echo "    (feed $id not downloaded, left out)" >&2; fi
  done
  mkdir -p "$T/build/feeds"
  while [[ ${#ids[@]} -gt 0 ]]; do
    rm -f "$T"/build/feeds/*.failed
    for id in "${ids[@]}"; do
      while (($(jobs -rp | wc -l) >= $(nproc))); do wait -n || true; done
      {
        prepare_feed "$id" 2>"$T/build/feeds/$id.log" || echo $? >"$T/build/feeds/$id.failed"
        [[ ! -s "$T/build/feeds/$id.log" ]] || { echo "    $id:"; sed 's/^/  /' "$T/build/feeds/$id.log"; } >&2
        rm -f "$T/build/feeds/$id.log"
      } &
    done
    wait
    # (a log or .path that couldn't be written is a full disk too, without an exit code)
    if grep -qsx 28 "$T"/build/feeds/*.failed || disk_full "$T/build/feeds"; then no_room "unpacking the feeds"; fi
    again=()
    for id in "${ids[@]}"; do
      [[ -e "$T/build/feeds/$id.failed" ]] || continue
      feed_broken "$id" "could not be unpacked" || return 1
      again+=("$id")
      # a feed that left out trips because this one has them (not_in): with what is there now
      for line in "${TRANSIT_PREPARE[@]}"; do
        if [[ $line == *"|--not-in|"*"/$id.gtfs.zip" ]]; then again+=("${line%%|*}"); fi
      done
    done
    # Each once (two at a time would write the same folder), and those that still have a file
    ids=()
    if [[ ${#again[@]} -gt 0 ]]; then
      while read -r id; do
        if [[ -s "$T/feeds/$id.gtfs.zip" ]]; then ids+=("$id"); fi
      done < <(printf '%s\n' "${again[@]}" | sort -u)
    fi
  done
  # (the folders are gone when transit-feeds.py writes the day's report)
  local what
  for what in misplaced one-night; do
    find "$T/build/feeds" -maxdepth 1 -name "*.$what" -size +0 -print0 | sort -z | xargs -0r cat >"$T/build/$what.md"
  done
}

# A full disk is no feed's fault: every feed would seem broken, one after the other.
disk_full() { # folder
  (($(df --output=avail -BM "$1" | tail -1 | tr -d ' M') < 200))
}
no_room() { # doing what
  local said
  said="the disk is full after $1:$(df -h --output=avail,size,target "$T/build/feeds" "$T/build" |
    awk 'NR > 1 && !seen[$3]++ {printf " %s of %s free on %s.", $1, $2, $3}')"
  echo "$said" >&2
  if [[ -n ${GITHUB_ACTIONS:-} ]]; then echo "::error::$said" >&2; fi
  # (other services may need this disk)
  rm -rf "$T/build/feeds"/*
  exit 1
}

# feed_broken <id> <why>: its older file comes back, or it is left out (also on the import
# workflow's page). Fails when it is required and has none.
feed_broken() {
  local said rc=0
  said="$(python3 -I "$ROOT/scripts/data/transit-feeds.py" broken "$1" "$2" 2>&1)" || rc=$?
  echo "$said" >&2
  if [[ -n ${GITHUB_ACTIONS:-} ]]; then
    echo "::$([[ $rc == 0 ]] && echo warning || echo error)::${said#==> }" >&2
  fi
  return "$rc"
}

# The feed whose file made the last import fail, and why: "<id> <why>" (nothing when it didn't
# fail in a feed). MOTIS' log of the step names the feed it couldn't load, and when it died
# without a word, the one it was loading.
feed_that_failed() {
  python3 -I - "$T/build/data/logs/tt.txt" <<'PY'
import re, sys
try:
    log = open(sys.argv[1], encoding="utf-8", errors="replace").read()
except FileNotFoundError:
    sys.exit()
feed = r"/transit/(?:build/)?feeds/([a-z0-9-]+)(?:\.gtfs\.zip)?"
if m := re.search(rf"\[VERIFY FAIL\] (.*{feed}.*)", log):  # "failed to load …", "unable to open zip at …"
    print(m[2], m[1])
elif (m := list(re.finditer(rf"loading {feed}\s*$", log, re.M))) and "finished gtfs parser" not in log[m[-1].end():]:
    print(m[-1][1], "MOTIS crashed while loading it")
PY
}

# The classes of transport (MOTIS' clasz) that take bikes when a feed doesn't say.
BIKES_ON_BOARD="REGIONAL SUBURBAN SUBWAY TRAM SHIP"

write_config() { # file, with_timetable (1/0)
  local out=$1 with_tt=$2
  {
    cat <<YAML
# Generated by scripts/data/import-transit.sh — edit the script, not this file.
server:
  port: 8080
  web_folder: /nonexistent
user_agent: OpenWebMap-transit
logging:
  # "debug" logs every realtime update that can't be matched to a trip (thousands/minute)
  log_level: info
$([[ $STREET_GRAPH == 1 ]] && echo "osm: /osm/region.osm.pbf")
# walks and shared vehicles to/from the stops: apps/transit (offsets in POST /api/v6/plan)
street_routing: $([[ $STREET_GRAPH == 1 ]] && echo true || echo false)
osr_footpath: false
geocoding: false
reverse_geocoding: false
elevators: false
limits:
  stoptimes_max_results: 200
  plan_max_results: 32
  plan_max_search_window_minutes: 720
  stops_max_results: 2000
  onetomany_max_many: 32
  # hikes by public transport (apps/transit/src/hikes.ts): every stop within 3 h of a start
  # (97,000 from Düsseldorf; over the limit MOTIS answers nothing); not routed by the
  # gateway, only the transit service asks
  onetoall_max_results: 250000
  onetoall_max_travel_minutes: 180
  routing_max_timeout_seconds: 20
  street_routing_max_prepost_transit_seconds: 1800
  street_routing_max_direct_seconds: 7200
  max_max_matching_distance: 250
YAML
    write_gbfs
    [[ $with_tt == 1 ]] || return 0
    cat <<YAML
timetable:
  # the import's own day, not TODAY: MOTIS hashes the config's text, and with the literal
  # TODAY an import of unchanged feeds would keep the old 60 days (starting days ago)
  first_day: $FIRST_DAY
  num_days: $DAYS
  # (no extend_calendar here without TRANSIT_FEED_WINDOW=0: it brings back the services that
  # end before these days, and prepare_feed has left their trips out)
  railviz: false
  with_shapes: true
  adjust_footpaths: true
  # the same train in the DE and NL feeds (cross-border services) becomes one trip
  merge_dupes_inter_src: true
  link_stop_distance: 100
  update_interval: 60
  http_timeout: 30
  max_footpath_length: 15
  datasets:
YAML
    local line id url rt rt_id rt_url adapter n
    CONFIG_DATASETS=()
    for line in "${TRANSIT_FEEDS[@]}"; do
      IFS='|' read -r id url _ <<<"$line"
      [[ -s "$T/feeds/$id.gtfs.zip" ]] || continue
      CONFIG_DATASETS+=("$id")
      echo "    $id:"
      echo "      path: $(cat "$T/build/feeds/$id.path")"
      # bikes on board where the feed says nothing (GTFS bikes_allowed 0, nearly all of DELFI):
      # regional trains, S-Bahn, U-Bahn, trams and ferries take them, long-distance trains and buses don't
      # (docs/data-sources/transit.md#bikes). A feed's own yes or no wins.
      echo "      clasz_bikes_allowed:"
      for clasz in $BIKES_ON_BOARD; do echo "        $clasz: true"; done
      rt=()
      n=0
      if [[ "${TRANSIT_RT:-1}" != 0 ]]; then
        for rt_line in "${TRANSIT_RT_FEEDS[@]}"; do
          IFS='|' read -r rt_id rt_url _ adapter <<<"$rt_line"
          [[ $rt_id == "$id" ]] || continue
          [[ $RT_RELAY == 1 || -z $adapter ]] || continue
          n=$((n + 1))
          # the same ids as write_rt_feeds
          if [[ $RT_RELAY == 1 ]]; then rt_url="$RT_RELAY_URL/internal/gtfs-rt/$id-$n"; fi
          rt+=("$rt_url")
        done
      fi
      if [[ ${#rt[@]} -gt 0 ]]; then
        echo "      rt:"
        for rt_url in "${rt[@]}"; do echo "        - url: $rt_url"; done
      fi
    done
  } >"$out"
}

# osmium-tool in a container (same image as download.sh)
osmium_image() {
  docker build -q - <<'DOCKERFILE'
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends osmium-tool && rm -rf /var/lib/apt/lists/*
DOCKERFILE
}

# region.osm.pbf is a merge of several Geofabrik extracts with different dates, so objects
# on the borders can be in it twice in different versions (Valhalla doesn't mind, MOTIS'
# OSM reader aborts). time-filter keeps only the newest version of each object; the
# tags filter drops what street routing for pedestrians doesn't need (buildings, land use,
# POIs …): 7.2 GB → 1.7 GB (~5 min).
prepare_osm() {
  [[ -s "$REGION_OSM" ]] || { echo "no $REGION_OSM — run scripts/data/download.sh osm first" >&2; exit 1; }
  if [[ "${FORCE:-0}" != 1 && -s "$OSM" && "$OSM" -nt "$REGION_OSM" ]]; then
    echo "==> transit.osm.pbf is up to date (kept)"
    return
  fi
  echo "==> Preparing the street network for MOTIS (data/transit/osm/transit.osm.pbf)"
  local start=$SECONDS
  docker run --rm -u "$(id -u):$(id -g)" -v "$REGION_OSM:/in/region.osm.pbf:ro" -v "$T/osm:/out" \
    "$(osmium_image)" sh -c '
      set -e
      osmium time-filter /in/region.osm.pbf -o /out/.latest.osm.pbf -f pbf --overwrite
      osmium tags-filter /out/.latest.osm.pbf \
        nwr/highway nwr/public_transport nwr/railway nwr/area:highway nwr/footway \
        nwr/entrance nwr/elevator nwr/indoor nwr/level r/type=restriction \
        -o /out/.filtered.osm.pbf -f pbf --overwrite
      rm /out/.latest.osm.pbf
      # A few border ways (~10) still reference nodes that are in none of the extracts
      # (edited between the extract dates); MOTIS aborts on them ("invalid location").
      osmium check-refs --show-ids /out/.filtered.osm.pbf 2>&1 |
        sed -n "s/^n[0-9]* in \\(w[0-9]*\\)$/\\1/p" | sort -u >/out/.broken-ways.txt || true
      echo "    dropping $(wc -l </out/.broken-ways.txt) ways with missing nodes"
      if [ -s /out/.broken-ways.txt ]; then
        osmium removeid -i /out/.broken-ways.txt /out/.filtered.osm.pbf \
          -o /out/transit.osm.pbf.part -f pbf --overwrite
        rm /out/.filtered.osm.pbf
      else
        mv /out/.filtered.osm.pbf /out/transit.osm.pbf.part
      fi
      rm /out/.broken-ways.txt' || exit 1
  mv "$T/osm/transit.osm.pbf.part" "$OSM" || exit 1
  echo "    $(du -h "$OSM" | cut -f1) after $(( (SECONDS - start) / 60 )) min"
}

# docker's options for a memory limit: TRANSIT_IMPORT_MEM plus 12 GB of swap, or none
memory_limit() { # 11g | none
  [[ $1 == none ]] && return
  [[ $1 =~ ^[0-9]+g$ ]] || { echo "TRANSIT_IMPORT_MEM: whole GB like 11g, or none (got $1)" >&2; return 1; }
  echo "--memory $1 --memory-swap $(( ${1%g} + 12 ))g"
}

# Runs `motis import` in a container and records its peak memory use.
# (errexit is off in here and in prepare_osm, build() calls this in an `if`: `|| exit 1` where
# a failure isn't the import's)
run_import() { # config file name (in data/transit/build), extra args...
  local cfg=$1
  shift
  local osm_mount=()
  if [[ $STREET_GRAPH == 1 ]]; then
    prepare_osm
    osm_mount=(-v "$OSM:/osm/region.osm.pbf:ro")
  fi
  # (under the lock, any import container is a leftover: a killed run's, the timer's after
  # systemd stopped it …)
  # (this checkout's: the label holds its data/transit; another checkout has its own lock)
  docker ps -aq --filter "label=org.openwebmap.transit-import=$T" | xargs -r docker rm -f >/dev/null
  docker rm -f "$IMPORT_NAME" >/dev/null 2>&1 || true # (one from before the label)
  local id peakfile="$T/build/.peak-memory" anonfile="$T/build/.peak-anon"
  # (an import that dies at once mustn't report the last one's peak)
  rm -f "$peakfile" "$anonfile"
  local start limit
  limit="$(memory_limit "$MEM")" || exit 1
  start=$(date +%s)
  # shellcheck disable=SC2086 # (options, split on purpose)
  docker run -d --name "$IMPORT_NAME" $limit --label "org.openwebmap.transit-import=$T" -u "$(id -u):$(id -g)" \
    -e NIGIRI_WALKS=/transit/walks.txt -e NIGIRI_WALKS_WANTED=/transit/build/walks-wanted.txt \
    -e NIGIRI_WAYS=/transit/build/station-ways.txt \
    -v "$T:/transit" "${osm_mount[@]}" -w /transit/build -e NIGIRI_MERGE_KEEP="${TRANSIT_KEEP[*]}" \
    "$MOTIS_IMAGE" /motis import -c "$cfg" -d data "$@" >/dev/null ||
    { echo "the import container didn't start" >&2; exit 1; }
  id="$(docker inspect -f '{{.Id}}' "$IMPORT_NAME")"
  # the container's cgroup is gone after it exits: sample its peak memory while it runs.
  # memory.peak counts the page cache of the files MOTIS reads and writes too, which the
  # kernel drops at the limit; what the import really needs is its anonymous memory (heap)
  # and what of it is swapped out, sampled each second: it grows by ~1 GB in 10 s at most
  (
    cg="/sys/fs/cgroup/system.slice/docker-$id.scope"
    max=0
    while [[ -r $cg/memory.peak ]]; do
      cat "$cg/memory.peak" >"$peakfile" 2>/dev/null
      # (swapcached: pages read back from swap that are still in both)
      a="$(cat "$cg/memory.stat" "$cg/memory.swap.current" 2>/dev/null | awk '
        $1 == "anon" {a += $2} $1 == "swapcached" {a -= $2} NF == 1 {a += $1}
        END {printf "%.0f", a}')" || true
      if ((a > max)); then max=$a && echo "$max" >"$anonfile"; fi
      sleep 1
    done
  ) &
  local sampler=$!
  docker logs -f "$IMPORT_NAME" &
  local logs=$!
  local code
  code="$(docker wait "$IMPORT_NAME")"
  # ended from outside (out of memory, Docker or the machine stopping): no feed's fault
  KILLED=0
  if [[ ! $code =~ ^[0-9]+$ || $code == 12[5-7] || $code == 137 || $code == 143 ||
    "$(docker inspect -f '{{.State.OOMKilled}}' "$IMPORT_NAME")" != false ]]; then KILLED=1; fi
  kill $logs $sampler 2>/dev/null || true
  docker rm "$IMPORT_NAME" >/dev/null
  local peak anon
  peak="$(cat "$peakfile" 2>/dev/null || echo 0)"
  anon="$(cat "$anonfile" 2>/dev/null || echo 0)"
  echo "==> motis import ($cfg) exited with $code after $(( ($(date +%s) - start) / 60 )) min," \
    "peak memory $(( peak / 1024 / 1024 )) MiB with page cache;" \
    "heap, swapped parts included: $(( anon / 1024 / 1024 )) MiB"
  [[ $code == 0 ]]
}

build_osr() {
  [[ $STREET_GRAPH == 1 ]] || { echo "MOTIS has no street graph of its own (TRANSIT_STREET_GRAPH=1 for one)" >&2; exit 1; }
  echo "==> Street routing data (OSM) for MOTIS"
  write_config "$T/build/config-osr.yml" 0
  run_import config-osr.yml --filter osr
}

# The stations' exits and the ways to the platforms, only from the folders used for this import:
# station-exits.json for the transit service, station-ways.txt for the changes over the street (add_walks.cc).
station_exits() {
  local exits="$T/build/station-exits.json" id folder feeds=() options=(--ways "$STATION_WAYS")
  # (made by the monthly map build: build-overlays.sh entrances)
  if [[ -s "$ENTRANCES" ]]; then options+=(--entrances "$ENTRANCES"); fi
  rm -f "$exits"
  : >"$STATION_WAYS"
  for id in "${CONFIG_DATASETS[@]}"; do
    folder="$T/build/feeds/$id"
    if [[ -f "$folder.from" ]]; then feeds+=("$id=$folder"); fi
  done
  if ((${#feeds[@]})) &&
    ! python3 -I "$ROOT/scripts/data/transit-exits.py" "${options[@]}" "${feeds[@]}" >"$exits"; then
    echo "    could not read the stations' exits, leaving them out" >&2
    rm -f "$exits"
    : >"$STATION_WAYS"
  fi
}

build() {
  # a build that fails from here on mustn't be swapped in by `swap` later
  rm -f "$T/build/data/.import-done"
  echo "==> MOTIS import: timetables$([[ $STREET_GRAPH == 1 ]] && echo " + street graph (OSM)")"
  # the feed files this import uses (refresh-transit.sh compares them with the next download),
  # taken before anything reads them: a feed replaced after this (a remote-build.sh fetch
  # doesn't take the lock) makes the record older than the import, never newer, so the next
  # refresh imports again instead of skipping
  local feeds_used failed id new tries=0
  python3 -I "$ROOT/scripts/data/transit-feeds.py" required || exit 1
  # (MOTIS doesn't count these files among the timetable's inputs)
  touch -a "$WALKS"
  if [[ $WALKS -nt $T/build/data/meta/tt.json || $ENTRANCES -nt $T/build/data/meta/tt.json ]]; then rm -f "$T/build/data/meta/tt.json"; fi
  while true; do
    feeds_used="$(cd "$T/feeds" && stat -c '%n %s %Y' -- *.gtfs.zip 2>/dev/null || true)"
    prepare_feeds
    write_config "$T/build/config.yml" 1
    grep -E '^    [a-z0-9-]+:$' "$T/build/config.yml" | tr -d ' :' | xargs echo "    datasets:"
    station_exits
    rm -f "$T/build/data/logs/tt.txt" "$WALKS_WANTED"
    if run_import config.yml; then break; fi
    if disk_full "$T/build"; then no_room "the import"; fi
    [[ $KILLED == 0 ]] || { echo "the import was killed (out of memory? limit $MEM)" >&2; exit 1; }
    failed="$(feed_that_failed)"
    id="${failed%% *}"
    if [[ -z $id ]]; then
      # not in one feed (e.g. while joining them): once more with today's files alone where the next
      # ones were joined with them, and then with every file of the last import
      new="$(find "$T/feeds" -maxdepth 1 -name '*.gtfs.zip.alone' -printf '%f\n' | sort)"
      [[ -n $new ]] || new="$(find "$T/feeds" -maxdepth 1 -name '*.gtfs.zip.prev' -printf '%f\n' | sort)"
      [[ -n $new ]] || { echo "the import failed, and not in a feed" >&2; exit 1; }
      for id in $new; do
        feed_broken "${id%%.*}" "the import failed after loading the feeds" || exit 1
      done
      continue
    fi
    ((++tries <= ${TRANSIT_MAX_BROKEN:-10})) || { echo "$tries feeds broke the import: giving up" >&2; exit 1; }
    feed_broken "$id" "${failed#* }" || exit 1
  done
  python3 -I "$ROOT/scripts/data/transit-feeds.py" imported
  echo "$feeds_used" >"$T/build/data/.feeds"
  write_gbfs_feeds "$T/build/data"
  write_rt_feeds "$T/build/data/gtfsrt-feeds.json"
  python3 -I "$ROOT/scripts/data/transit-short-transfers.py" "$T/build" "${CONFIG_DATASETS[@]}"
  # the stops whose timetable ends, for the apps to say so (without it they say "no departures")
  local ended="$T/build/data/ended-stops.sqlite"
  rm -f "$ended"
  if ! printf '%s\n' "${TRANSIT_PREPARE[@]}" |
    python3 -I "$ROOT/scripts/data/transit-ended.py" "$T/feeds" "$ended" "$FIRST_DAY" "$DAYS" "${CONFIG_DATASETS[@]}"; then
    echo "    could not look for timetables that end" >&2
    rm -f "$ended" "$ended.part"
  fi
  # Match live predictions and notices only to this import. A failed index loses
  # those updates, never a timetable or a day of other publishers' predictions.
  local calls="$T/build/data/gtfsrt.sqlite"
  rm -f "$calls"
  if grep -q '"adapter"' "$T/build/data/gtfsrt-feeds.json" &&
     ! python3 -I "$ROOT/scripts/data/transit-realtime.py" "$T/build" "$FIRST_DAY"; then
    echo "    realtime index unavailable" >&2
    rm -f "$calls"
  fi
  # (for the transit service, which walks to the exits itself)
  rm -f "$T/build/data/station-exits.json"
  if [[ -s "$T/build/station-exits.json" ]]; then mv "$T/build/station-exits.json" "$T/build/data/"; fi
  # Optional, like the forecast on a ride. Never carry yesterday's index into a new
  # build or let a missing forecast prevent the timetables from going live.
  local forecasts="$T/build/data/occupancy.sqlite" archive="$T/build/occupancy.zip"
  rm -f "$forecasts"
  if [[ $STREET_GRAPH != 1 && " ${CONFIG_DATASETS[*]} " == *" ch "* ]]; then
    if ! curl -fsSL --max-filesize 250000000 --max-time 180 -A OpenWebMap-data-scripts \
      -o "$archive" https://data.opentransportdata.swiss/dataset/occupancy-forecast-json-dataset/permalink ||
      ! python3 -I "$ROOT/scripts/data/transit-occupancy.py" "$archive" "$forecasts" "$(TZ=Europe/Zurich date +%F)"; then
      echo "    Swiss occupancy forecasts unavailable, continuing without them" >&2
      rm -f "$forecasts"
    fi
    rm -f "$archive"
  fi
  if [[ $STREET_GRAPH != 1 ]]; then
    # a build from before (with a street graph) leaves it behind: MOTIS doesn't load it, so
    # don't copy 6 GB of it into live/. Its step hashes go too, or a later
    # TRANSIT_STREET_GRAPH=1 import would take the deleted files as done.
    rm -rf "$T/build/data/osr" "$T/build/data/way_matches.bin" "$T/build/data/way_matches_idx.bin" \
      "$T/build/data/meta/osr.json" "$T/build/data/meta/matches.json"
  fi
  # the unpacked feeds (~6 GB for DE + NL + LU, 1.6–2.6 GB more for CH) aren't needed after the import: the server
  # doesn't read them, and tomorrow's window differs. (the folder itself stays: it may be a disk
  # of its own, scripts/ci/runner-disk.sh)
  rm -rf "$T/build/feeds"/*
  # our times to change, for the publishers whose portal asks for them (never fails the import)
  python3 -I "$ROOT/scripts/data/transit-feeds.py" transfers "$T/build/data/transfer-times" || true
  # the day's report, the credits page's feeds and what the monitor should alert about
  python3 -I "$ROOT/scripts/data/transit-feeds.py" report "$T/build/data" || true
  date -Is >"$T/build/data/.import-done"
}

# Asks for the walks the last import lacked. The next import adds them: a day later is soon
# enough for a new stop, and Valhalla isn't needed for an import. Never fails: an import
# without some walks is still a good one.
walks() {
  local url="${TRANSIT_WALKS_URL-http://localhost:8002}"
  # (MOTIS without our patch lists none, nor does an import that had nothing to do)
  [[ -n $url && -s $WALKS_WANTED ]] || return 0
  echo "==> Walks between stops, for the next import"
  python3 -I "$ROOT/scripts/data/transit-walks.py" "$WALKS" "$WALKS_WANTED" --url "$url" \
    --minutes "${TRANSIT_WALKS_MINUTES:-20}" || echo "    failed: the walks stay as they are" >&2
}

swap() {
  [[ -f "$T/build/data/.import-done" ]] || { echo "no finished build in $T/build/data" >&2; exit 1; }
  echo "==> Swapping the new transit data in (data/transit/live)"
  # staged as live.local, not live.next: that is where remote-build.sh's fetch leaves a build
  # from another machine for its own swap (live.new: what this script staged before)
  "$ROOT/scripts/data/packed-files.sh" drop "$T/live.local" "$T/live.new"
  # reflink copy: instant on btrfs/xfs, a real copy elsewhere. The build directory stays,
  # so the next import can reuse unchanged steps.
  cp -a --reflink=auto "$T/build/data" "$T/live.local"
  # swap-staged.sh renames it into place, restarts motis and transit (if they run) and asks
  # for a real plan through the gateway (HEALTH_TIMEOUT, TRANSIT_URL, HEALTH_FROM/TO). If
  # that fails, the previous data goes back (the new data stays as live.failed) and this
  # fails: the next refresh imports again instead of finding the new feeds already live. It
  # also repairs an interrupted swap first.
  STAGED=.local "$ROOT/scripts/data/swap-staged.sh" "$ROOT" transit
}

case "$what" in
  osr) build_osr ;;
  build) build ;;
  swap) swap ;;
  walks) walks ;;
  # (not `build && swap`: errexit is off on the left of &&, a failed import would go on)
  all)
    build
    swap
    walks
    ;;
  *) echo "unknown target: $what" >&2; exit 1 ;;
esac
