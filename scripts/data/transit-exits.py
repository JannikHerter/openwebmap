#!/usr/bin/env python3
"""The street exits of each platform, with the publisher's times for the way, for apps/transit.

    transit-exits.py [--ways FILE] ID=FEED_FOLDER… >station-exits.json

{"ID_stop": [{"lat", "lon", "label", "in", "out"}]}: whole seconds from the exit to the platform and
back, only where every part of a way has a time. `label` is DELFI's name of the exit.
FILE gets the same for the import (transit-motis/nigiri.walks.patch): "lat lng lat lng in out" per
platform and exit, positions in 1e-5 degrees, -1 for a way without a time.
docs/data-sources/transit.md#ways-inside-stations
"""
import argparse
import csv
import heapq
import json
import math
import re
import sys
from collections import defaultdict
from pathlib import Path

# An exit farther from its platform, as the crow flies, is in a wrong place, or not one people take.
MAX_M = 1000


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


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--ways", type=Path)
    p.add_argument("feeds", nargs="+")
    args = p.parse_args()
    result, ways = {}, []
    for arg in args.feeds:
        feed, _, folder = arg.partition("=")
        try:
            stations = list(station_exits(Path(folder)))
            result |= {f"{feed}_{stop}": found for stop, _, found in stations}
            ways += [(*at, e["lat"], e["lon"], e.get("in", -1), e.get("out", -1))
                     for _, at, found in stations if all(map(math.isfinite, at)) for e in found]
        except (KeyError, OSError, ValueError, csv.Error) as e:
            print(f"    {feed}: no ways inside its stations ({e!r})", file=sys.stderr)
    if args.ways:
        # (the positions as nigiri rounds them, lround: halves away from zero)
        args.ways.write_text("".join(
            " ".join(str(math.floor(abs(x) * 1e5 + 0.5) * (1 if x >= 0 else -1)) for x in way[:4])
            + f" {way[4]} {way[5]}\n" for way in ways), encoding="ascii")
    print(f"    ways inside stations: {len(result)} platforms", file=sys.stderr)
    json.dump(result, sys.stdout, ensure_ascii=False, separators=(",", ":"))
