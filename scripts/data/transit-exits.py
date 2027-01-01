#!/usr/bin/env python3
"""The street exits of each platform, with the publisher's times for the way, for apps/transit.

    transit-exits.py [--ways FILE] [--entrances FILE] ID=FEED_FOLDER… >station-exits.json

{"ID_stop": [{"lat", "lon", "label", "in", "out"}]}: whole seconds from the exit to the platform and
back, only where every part of a way has a time. `label` is DELFI's name of the exit.
FILE gets the same for the import (transit-motis/nigiri.walks.patch): "lat lng lat lng in out
estimate" per platform and exit, positions in 1e-5 degrees, -1 for a way without a time, 1 for an estimate.
With --entrances (OSM's, scripts/data/transit-entrances.py) the metro platforms without a publisher's
time get an estimate: the straight line from the entrance, and INSIDE_S.
docs/data-sources/transit.md#ways-inside-stations
"""
import argparse
import csv
import heapq
import json
import math
import operator
import re
import sys
from collections import defaultdict
from pathlib import Path

# An exit farther from its platform, as the crow flies, is in a wrong place, or not one people take.
MAX_M = 1000

# The estimate for metros: seconds more than the straight line between entrance and platform, and which
# entrances belong to a station. Measured: docs/data-sources/transit.md#metros-without-times
INSIDE_S = 45
WALK_MPS = 1.2  # (as apps/transit)
ENTRANCE_M = 200
SAME_STATION_M = 50
METRO = {"1", "400", "401", "402"}  # (the route_types that are SUBWAY for MOTIS)
CELL = 0.005  # degrees: more than ENTRANCE_M up to 68° north


def rows(path):
    with path.open(encoding="utf-8-sig", newline="") as src:
        yield from csv.DictReader(src)


def number(text):
    try:
        return float(text or "")
    except ValueError:
        return math.nan


def label_of(row):
    label = (row.get("stop_desc") or "").strip()
    if not label.startswith("Zugang "):
        return None
    # "Zugang Gl. 81 Süd" can be reached from track 82. Naming another
    # platform here would look like an instruction to change tracks.
    label = label.removeprefix("Zugang ").strip()
    if re.match(r"(?:(?:\d+|Aufzug|Rampe|Treppe)\s+)?"
                r"(?:Gleise?|Gl\.?|(?:Bahn)?steig)(?:\b|\d)", label, re.I):
        return None
    return label


def distance_m(a, b):
    return math.hypot(a[0] - b[0], (a[1] - b[1]) * math.cos(math.radians(a[0]))) * 111_195


def reached(links, start, exits, junctions):
    """{exit: seconds} on the quickest way through junctions. Infinite: a part of it has no time."""
    best, found, queue = {start: 0}, {}, [(0, start)]
    while queue:
        s, node = heapq.heappop(queue)
        if s > best[node]:
            continue
        for other, seconds in links.get(node, ()):
            t = s + seconds
            if other in best and best[other] <= t:
                continue
            best[other] = t
            if other in exits:
                found[other] = t
            elif other in junctions:
                heapq.heappush(queue, (t, other))
    return found


def station_exits(feed):
    # DELFI also links exits to other exits and to stops across the street.
    # Stay inside one station and end the search at the first street access.
    parents, exits, platforms, junctions = {}, {}, {}, set()
    for row in rows(feed / "stops.txt"):
        parent = row.get("parent_station")
        if not parent:
            continue
        stop, kind = row["stop_id"], row.get("location_type") or "0"
        at = (number(row["stop_lat"]), number(row["stop_lon"]))
        parents[stop] = parent
        if kind == "0":
            platforms[stop] = at
        elif kind == "3":
            junctions.add(stop)
        elif kind == "2" and abs(at[0]) <= 90 and abs(at[1]) <= 180:
            exits[stop] = (*at, label_of(row))

    out, back = defaultdict(list), defaultdict(list)
    for row in rows(feed / "pathways.txt"):
        a, b = row["from_stop_id"], row["to_stop_id"]
        if a not in parents or parents[a] != parents.get(b):
            continue
        seconds = number(row.get("traversal_time"))
        if not seconds > 0:
            seconds = math.inf
        ways = [(a, b), (b, a)] if row["is_bidirectional"] == "1" else [(a, b)]
        for x, y in ways:
            out[x].append((y, seconds))
            back[y].append((x, seconds))

    for platform, at in platforms.items():
        leave = reached(out, platform, exits, junctions)
        enter = reached(back, platform, exits, junctions)
        found = []
        for stop in sorted({*leave, *enter}):
            lat, lon, label = exits[stop]
            if distance_m(at, (lat, lon)) > MAX_M:
                continue
            row = {"lat": lat, "lon": lon}
            if label and stop in leave:
                row["label"] = label
            for name, ways in (("in", enter), ("out", leave)):
                if ways.get(stop, math.inf) < math.inf:
                    row[name] = round(ways[stop])
            if len(row) > 2:
                found.append(row)
        if found:
            yield platform, at, found


def column(path, *names):
    """Tuples of these columns. Quicker than rows(): Germany has 60 million stop times."""
    with path.open(encoding="utf-8-sig", newline="") as src:
        lines = csv.reader(src)
        header = [name.strip() for name in next(lines, [])]
        yield from map(operator.itemgetter(*map(header.index, names)), filter(None, lines))


def metro_platforms(feed):
    """{stop: (position, station)} of the stops that metros call at."""
    routes = {route for route, kind in column(feed / "routes.txt", "route_id", "route_type") if kind in METRO}
    if not routes:
        return {}
    trips = {trip for trip, route in column(feed / "trips.txt", "trip_id", "route_id") if route in routes}
    called = {stop for trip, stop in column(feed / "stop_times.txt", "trip_id", "stop_id") if trip in trips}
    return {row["stop_id"]: ((number(row["stop_lat"]), number(row["stop_lon"])), row.get("parent_station") or row["stop_id"])
            for row in rows(feed / "stops.txt") if row["stop_id"] in called}


def near_entrances(platforms, entrances):
    """{platform: entrances}. An entrance is the nearest station's, and that of platforms hardly farther."""
    cells = defaultdict(list)
    for stop, (at, _) in platforms.items():
        if all(map(math.isfinite, at)):
            cells[math.floor(at[0] / CELL), math.floor(at[1] / CELL)].append(stop)
    found = defaultdict(list)
    for entrance in entrances:
        y, x = (math.floor(v / CELL) for v in entrance)
        near = [(distance_m(entrance, platforms[stop][0]), stop)
                for a in (-1, 0, 1) for b in (-1, 0, 1) for stop in cells.get((y + a, x + b), ())]
        near = [n for n in near if n[0] <= ENTRANCE_M]
        if not near:
            continue
        nearest, stop = min(near)
        station = platforms[stop][1]
        for m, other in near:
            if platforms[other][1] == station or m <= nearest + SAME_STATION_M:
                found[other].append((entrance, round(m / WALK_MPS + INSIDE_S)))
    return found


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--ways", type=Path)
    p.add_argument("--entrances", type=Path)
    p.add_argument("feeds", nargs="+")
    args = p.parse_args()
    result, ways, metros = {}, [], {}
    for arg in args.feeds:
        feed, _, folder = arg.partition("=")
        if args.entrances:
            try:
                metros |= {f"{feed}_{stop}": (at, f"{feed}_{station}")
                           for stop, (at, station) in metro_platforms(Path(folder)).items()}
            except (IndexError, KeyError, OSError, ValueError, csv.Error) as e:
                print(f"    {feed}: no entrances for its metros ({e!r})", file=sys.stderr)
        if not (Path(folder) / "pathways.txt").exists():
            continue
        try:
            stations = list(station_exits(Path(folder)))
            result |= {f"{feed}_{stop}": found for stop, _, found in stations}
            ways += [(*at, e["lat"], e["lon"], e.get("in", -1), e.get("out", -1), 0)
                     for _, at, found in stations if all(map(math.isfinite, at)) for e in found]
        except (KeyError, OSError, ValueError, csv.Error) as e:
            print(f"    {feed}: no ways inside its stations ({e!r})", file=sys.stderr)
    given, estimated = len(result), 0
    if args.entrances:
        for platform, found in near_entrances(metros, json.loads(args.entrances.read_text())).items():
            named = result.get(platform, [])
            if any("in" in e or "out" in e for e in named):
                continue
            estimated += 1
            result[platform] = named + [{"lat": lat, "lon": lon, "in": s, "out": s} for (lat, lon), s in found]
            ways += [(*metros[platform][0], lat, lon, s, s, 1) for (lat, lon), s in found]
    if args.ways:
        # (the positions as nigiri rounds them, lround: halves away from zero)
        args.ways.write_text("".join(
            " ".join(str(math.floor(abs(x) * 1e5 + 0.5) * (1 if x >= 0 else -1)) for x in way[:4])
            + f" {way[4]} {way[5]} {way[6]}\n" for way in ways), encoding="ascii")
    print(f"    ways inside stations: {given} platforms"
          + (f", and an estimate for {estimated} of {len(metros)} metro platforms" if args.entrances else ""),
          file=sys.stderr)
    json.dump(result, sys.stdout, ensure_ascii=False, separators=(",", ":"))
