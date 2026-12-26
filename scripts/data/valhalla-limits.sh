#!/usr/bin/env bash
# Tightens Valhalla's service limits for a public deployment (defaults allow e.g. 5,000 km
# car routes with 20 stops) and sets the memory settings below. Run once after the first
# graph build (build-routing.sh runs it on every swap), then restart Valhalla:
#   scripts/data/valhalla-limits.sh && docker compose -f infra/docker-compose.yml restart valhalla
# The Valhalla image keeps existing values on restart (valhalla_build_config --merge-config).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONFIG="$ROOT/data/valhalla/valhalla.json"
[[ -f "$CONFIG" ]] || { echo "no $CONFIG — build the graph first (pnpm infra:up)" >&2; exit 1; }

# shellcheck source=regions.sh
source "$ROOT/scripts/data/regions.sh"
python3 -I - "$CONFIG" "$ROAD_ROUTE_LIMIT_M" <<'PY'
import json, os, sys
path = sys.argv[1]
road_limit = int(sys.argv[2])
if road_limit <= 0:
    raise SystemExit("ROAD_ROUTE_LIMIT_M must be positive")
c = json.load(open(path))
sl = c["service_limits"]
for costing in ("auto", "truck", "motorcycle"):
    sl[costing].update(max_distance=road_limit, max_locations=10)
# With the lower bounds (below) and 2 alternatives, as the apps ask, the slowest rides of up to 450 km
# keep one of openwebmap.org's six threads busy for about 15 s; the first time 95 % take under 25 s, single
# ones up to 50, and riders much slower than usual up to 27. Of 500 km: up to 25 s when asked again, of
# 1,000 km up to 55 s, and 2.5 min for a slow rider, longer than the apps wait (45 s). Memory is no
# problem at any of them.
# Estimated from runs with the twelve countries: docs/research/2026-12-long-routes.md#how-far-a-ride-may-be
sl["bicycle"].update(max_distance=450_000, max_locations=10)
# Walks have no lower bounds: 300 km cost Valhalla about half of what a bike route did without
# them (benchmark 2026-12-10, 22 city pairs up to 255 km: at most 5 s and 0.6 GB per walk; the
# bike up to 8 s). Keep apps/web valhalla.ts and the Android Router.kt in step.
sl["pedestrian"].update(max_distance=300_000, max_locations=10)
sl["motor_scooter"].update(max_distance=300_000, max_locations=10)
# Matrices (sources_to_targets, optimized_route): the app needs at most 6×6 stops
for costing in ("auto", "truck", "motorcycle", "motor_scooter", "bicycle", "pedestrian"):
    sl[costing].update(max_matrix_location_pairs=100)
# trace_attributes is used by the traffic service (map matching) and the app (route labels)
sl["trace"].update(max_distance=200_000, max_shape=16_000, max_search_radius=100)
# Map matching breaks a trace where two points are further apart than breakage_distance
# (default 2 km). Feed lines can have points 2-8 km apart on a straight motorway, so the
# traffic service asks for 6-8 km per request; without this Valhalla ignores that value and
# such a line fails to match (or matches only in part and is rejected as too short).
custom = c["meili"]["customizable"]
if "breakage_distance" not in custom:
    custom.append("breakage_distance")
# Map matching keeps an index of the roads in every 0.05° cell it has touched, per thread, and
# empties it only above this many cells: by default 100,240, so practically never. The traffic
# service matches places all over the map after each new graph. 7,600 of them, mostly Dutch: 2.7 GB
# of process memory and still growing, 0.9 GB with 200 cells and the same matches, for 10 to 30 %
# more CPU time while matching (six threads, 2026-12-23).
c["meili"].setdefault("grid", {})["cache_size"] = 200
sl["isochrone"].update(max_contours=2, max_time_contour=60, max_distance=25_000)
sl["max_alternates"] = 2
# The lower bounds for long routes (build-routing.sh, ADR 0023). A route they don't fit (none
# built yet, a bike rider's own speed far from the profile's, a ride weighed another way for an
# alternative) may only be as long as before them: over all stops as the crow flies, in meters.
c["thor"]["lower_bounds"] = {
    "directory": "/custom_files/lower-bounds",
    "required_beyond": {"auto": 1_500_000, "truck": 1_500_000, "motorcycle": 1_500_000, "bicycle": 300_000},
}
# How often a search from both ends may change from small roads (level 2) to larger ones before it
# leaves the small ones. With Valhalla's 100 it missed the best way on 71 of 398 car trips of
# 300-1,100 km, with 400 on 25, for 8 to 19 % more CPU time per route (ADR 0023). The second value is the most
# Valhalla accepts.
c["thor"]["bidirectional_astar"]["hierarchy_limits"]["max_up_transitions"]["2"] = 400
sl["hierarchy_limits"]["bidirectional_astar"]["max_allowed_up_transitions"]["2"] = 400
# Free the per-thread search memory (edge labels, reserved for up to millions of labels per
# algorithm) after each request instead of keeping it: a long-running Valhalla otherwise
# holds 1-2.7 GB of anonymous memory that it never uses again, which squeezes out the tile
# page cache on a small box. Benchmark (367 app-like requests, 2026-11-26): with a 3 GB
# limit 26 % faster (p50 16 vs 28 ms) and 0.6 GB less memory; with unlimited RAM the same
# for one client, ~5 % less throughput with 4 parallel clients (memory is re-allocated per
# request). VALHALLA_CLEAR_RESERVED_MEMORY=0 keeps Valhalla's default (false).
c["thor"]["clear_reserved_memory"] = os.environ.get("VALHALLA_CLEAR_RESERVED_MEMORY", "1") != "0"
# a new file renamed into place, with the old one's mode: the running Valhalla (and a
# restart in the middle of this) reads the whole old file or the whole new one, never half
with open(path + ".part", "w") as f:
    json.dump(c, f, indent=2)
os.chmod(path + ".part", os.stat(path).st_mode & 0o777)
os.replace(path + ".part", path)
print("service_limits updated:", {k: sl[k] for k in ("auto", "bicycle", "pedestrian")})
print("thor.clear_reserved_memory:", c["thor"]["clear_reserved_memory"])
PY
