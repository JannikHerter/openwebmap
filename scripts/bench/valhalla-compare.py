#!/usr/bin/env python3
"""Do two Valhalla graphs answer the apps' requests the same? For a change to the graph build
that should change nothing (docs/research/2026-12-routing-build-scale.md).

    python3 -I scripts/bench/valhalla-compare.py <url A> <url B> [--bbox W,S,E,N] [--pairs 30]
    python3 -I scripts/bench/valhalla-compare.py http://localhost:18102 http://localhost:18103 \\
      --bbox 2.6,49.5,6.3,51.4

Sends the same requests to both and compares the whole JSON answers (routes, alternates,
times, maneuvers and their texts, street names, speed limits, lanes, elevation, polygons,
edge ids). The requests are those of the apps (apps/web/src/directions/valhalla.ts,
reach/isochrone.ts, apps/traffic/src/valhalla.ts): car with 2 alternates and live speeds
(date_time fixed, so both answer for the same time), truck, the four bike profiles and walking
with elevation_interval, wheelchair, isochrones, trace_attributes as the traffic service and
the route details ask it, /locate, a small matrix. Points are random in the box (seeded),
the same for both. Errors count as answers (both must fail the same way).

Exit status 0 if every answer is the same. Only reads; the two Valhallas are yours to start.
"""

import argparse
import json
import random
import sys
import urllib.error
import urllib.request

DT = {"type": 1, "value": "2026-12-09T08:30"}
LIVE = ["freeflow", "constrained", "predicted", "current"]
BIKES = {
    "city": {"bicycle_type": "Hybrid"},
    "road": {"bicycle_type": "Road", "use_roads": 0.6},
    "mountain": {"bicycle_type": "Mountain", "avoid_bad_surfaces": 0},
    "ebike": {"bicycle_type": "Hybrid", "cycling_speed": 22, "use_hills": 0.8},
}
TRAFFIC_ATTRS = ["edge.id", "edge.way_id", "edge.length", "edge.speed", "edge.speed_limit", "edge.road_class", "edge.use", "edge.begin_shape_index", "edge.end_shape_index", "shape"]


def post(base, path, body):
    req = urllib.request.Request(base + path, json.dumps(body).encode(), {"content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except ValueError:
            return e.code, None


def decode6(s):
    """Valhalla's encoded polyline (6 digits)."""
    out, i, lat, lon = [], 0, 0, 0
    while i < len(s):
        for which in (0, 1):
            shift = result = 0
            while True:
                b = ord(s[i]) - 63
                i += 1
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            d = ~(result >> 1) if result & 1 else result >> 1
            if which == 0:
                lat += d
            else:
                lon += d
        out.append((lat / 1e6, lon / 1e6))
    return out


def loc(p):
    return {"lon": p[0], "lat": p[1], "type": "break"}


def requests_for(a, b, i):
    """(name, path, body) for one pair of points."""
    auto = {"use_tolls": 0.5, "use_highways": 0.5, "use_ferry": 0.5, "speed_types": LIVE}
    route = lambda costing, opts, **extra: {
        "locations": [loc(a), loc(b)],
        "costing": costing,
        "costing_options": {costing: opts},
        "directions_options": {"units": "kilometers", "language": "de-DE"},
        **extra,
    }
    yield "auto + alternates", "/route", route("auto", auto, alternates=2, date_time=DT)
    yield "truck", "/route", route("truck", {**auto, "height": 4, "weight": 30}, alternates=2, date_time=DT)
    for name, bike in BIKES.items():
        yield f"bicycle {name}", "/route", route("bicycle", {"use_ferry": 0.5, **bike}, alternates=2, elevation_interval=30)
    yield "pedestrian", "/route", route("pedestrian", {"use_ferry": 0.5}, alternates=2, elevation_interval=30)
    yield "wheelchair", "/route", route("pedestrian", {"use_ferry": 0.5, "type": "wheelchair"}, alternates=2, elevation_interval=30)
    if i % 3 == 0:
        for costing, opts, minutes in (("auto", auto, 15), ("bicycle", {"use_ferry": 0.5, **BIKES["city"]}, 20), ("pedestrian", {"use_ferry": 0.5}, 15)):
            body = {"locations": [{"lon": a[0], "lat": a[1]}], "costing": costing, "costing_options": {costing: opts}, "contours": [{"time": minutes}], "polygons": True, "denoise": 0.3, "generalize": 30}
            if costing == "auto":
                body["date_time"] = DT
            yield f"isochrone {costing}", "/isochrone", body
    yield "locate", "/locate", {"locations": [{"lat": a[1], "lon": a[0], "radius": 50}, {"lat": b[1], "lon": b[0], "radius": 50}], "costing": "auto", "verbose": True}
    if i % 5 == 0:
        yield "matrix", "/sources_to_targets", {"sources": [loc(a), loc(b)], "targets": [loc(b), loc(a)], "costing": "auto", "costing_options": {"auto": auto}}


def first_diff(x, y, path="$"):
    if type(x) is not type(y):
        return f"{path}: {str(x)[:80]} != {str(y)[:80]}"
    if isinstance(x, dict):
        for k in sorted(set(x) | set(y)):
            if k not in x or k not in y:
                return f"{path}.{k}: only in {'A' if k in x else 'B'}"
            d = first_diff(x[k], y[k], f"{path}.{k}")
            if d:
                return d
        return None
    if isinstance(x, list):
        if len(x) != len(y):
            return f"{path}: {len(x)} != {len(y)} items"
        for n, (u, v) in enumerate(zip(x, y)):
            d = first_diff(u, v, f"{path}[{n}]")
            if d:
                return d
        return None
    return None if x == y else f"{path}: {str(x)[:80]} != {str(y)[:80]}"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("a")
    ap.add_argument("b")
    ap.add_argument("--bbox", default="5.75,49.45,6.5,50.15", help="W,S,E,N (default: Luxembourg)")
    ap.add_argument("--pairs", type=int, default=30)
    ap.add_argument("--seed", type=int, default=1)
    args = ap.parse_args()
    w, s, e, n = map(float, args.bbox.split(","))
    rnd = random.Random(args.seed)
    stats, diffs = {}, []
    for i in range(args.pairs):
        a = (round(rnd.uniform(w, e), 5), round(rnd.uniform(s, n), 5))
        b = (round(rnd.uniform(w, e), 5), round(rnd.uniform(s, n), 5))
        # half the pairs short (a town), so that walking and cycling find routes in their limits
        if i % 2:
            b = (round(a[0] + rnd.uniform(-0.05, 0.05), 5), round(a[1] + rnd.uniform(-0.04, 0.04), 5))
        reqs = list(requests_for(a, b, i))
        shapes = []
        for name, path, body in reqs:
            ra, rb = post(args.a, path, body), post(args.b, path, body)
            st = stats.setdefault(name, [0, 0, 0])
            st[0] += 1
            st[1] += ra[0] == 200
            if ra != rb:
                st[2] += 1
                diffs.append(f"{name} {a}->{b}: status {ra[0]}/{rb[0]} {first_diff(ra[1], rb[1])}")
            if name == "auto + alternates" and ra[0] == 200:
                shapes.append(decode6(ra[1]["trip"]["legs"][0]["shape"]))
        # the traffic service's map matching, and the route details' trace_attributes, on the route
        for shape in shapes:
            pts = [{"lat": la, "lon": lo} for la, lo in shape[:: max(1, len(shape) // 400)]]
            for name, body in (
                ("trace_attributes (traffic)", {"shape": pts, "costing": "auto", "shape_match": "map_snap", "trace_options": {"search_radius": 25, "breakage_distance": 6000, "interpolation_distance": 10}, "filters": {"attributes": TRAFFIC_ATTRS, "action": "include"}}),
                ("trace_attributes (all)", {"shape": pts, "costing": "auto", "shape_match": "map_snap"}),
            ):
                ra, rb = post(args.a, "/trace_attributes", body), post(args.b, "/trace_attributes", body)
                st = stats.setdefault(name, [0, 0, 0])
                st[0] += 1
                st[1] += ra[0] == 200
                if ra != rb:
                    st[2] += 1
                    diffs.append(f"{name}: status {ra[0]}/{rb[0]} {first_diff(ra[1], rb[1])}")
    print(f"{'request':30}{'sent':>6}{'ok (A)':>8}{'differ':>8}")
    for name, (sent, ok, diff) in stats.items():
        print(f"{name:30}{sent:6}{ok:8}{diff:8}")
    total = sum(v[0] for v in stats.values())
    print(f"{total} requests, {len(diffs)} differ")
    for d in diffs[:30]:
        print("  " + d)
    sys.exit(1 if diffs else 0)


if __name__ == "__main__":
    main()
