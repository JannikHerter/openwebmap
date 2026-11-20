#!/usr/bin/env bash
# Tightens Valhalla's service limits for a public deployment (defaults allow e.g. 5,000 km
# car routes with 20 stops). Run once after the first graph build, then restart Valhalla:
#   scripts/data/valhalla-limits.sh && docker compose -f infra/docker-compose.yml restart valhalla
# The Valhalla image keeps existing values on restart (valhalla_build_config --merge-config).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONFIG="$ROOT/data/valhalla/valhalla.json"
[[ -f "$CONFIG" ]] || { echo "no $CONFIG — build the graph first (pnpm infra:up)" >&2; exit 1; }

python3 -I - "$CONFIG" <<'PY'
import json, sys
path = sys.argv[1]
c = json.load(open(path))
sl = c["service_limits"]
# Region: DE + NL + BE + LU (longest sensible trip ≈ 1,300 km). The app allows 6 waypoints.
sl["auto"].update(max_distance=1_500_000, max_locations=10)
sl["bicycle"].update(max_distance=300_000, max_locations=10)
sl["pedestrian"].update(max_distance=100_000, max_locations=10)
sl["truck"].update(max_distance=1_500_000, max_locations=10)
sl["motorcycle"].update(max_distance=1_500_000, max_locations=10)
sl["motor_scooter"].update(max_distance=300_000, max_locations=10)
# Matrices (sources_to_targets, optimized_route): the app needs at most 6×6 stops
for costing in ("auto", "truck", "motorcycle", "motor_scooter", "bicycle", "pedestrian"):
    sl[costing].update(max_matrix_location_pairs=100)
# trace_attributes is used by the traffic service (map matching) and the app (route labels)
sl["trace"].update(max_distance=200_000, max_shape=16_000, max_search_radius=100)
sl["isochrone"].update(max_contours=2, max_time_contour=60, max_distance=25_000)
sl["max_alternates"] = 2
json.dump(c, open(path, "w"), indent=2)
print("service_limits updated:", {k: sl[k] for k in ("auto", "bicycle", "pedestrian")})
PY
