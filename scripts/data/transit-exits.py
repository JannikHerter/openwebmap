"""DELFI station exits reachable from each platform, for apps/transit."""
import csv
import json
import re
import sys
from collections import defaultdict
from pathlib import Path


def rows(path):
    with path.open(encoding="utf-8-sig", newline="") as src:
        yield from csv.DictReader(src)


def station_exits(feed):
    # DELFI also links exits to other exits and to stops across the street.
    # Stay inside one station and end the search at the first street access.
    parents, exits, platforms, junctions = {}, {}, [], set()
    for row in rows(feed / "stops.txt"):
        parent = row["parent_station"]
        if not parent:
            continue
        stop, kind = row["stop_id"], row["location_type"]
        parents[stop] = parent
        if kind in ("", "0"):
            platforms.append(stop)
        elif kind == "3":
            junctions.add(stop)
        elif kind == "2":
            label = row.get("stop_desc", "").strip()
            if not label.startswith("Zugang "):
                continue
            # "Zugang Gl. 81 Süd" can be reached from track 82. Naming another
            # platform here would look like an instruction to change tracks.
            label = label.removeprefix("Zugang ").strip()
            if re.match(r"(?:(?:\d+|Aufzug|Rampe|Treppe)\s+)?"
                        r"(?:Gleise?|Gl\.?|(?:Bahn)?steig)(?:\b|\d)", label, re.I):
                continue
            try:
                lat, lon = float(row["stop_lat"]), float(row["stop_lon"])
            except ValueError:
                continue
            if abs(lat) <= 90 and abs(lon) <= 180:
                exits[stop] = dict(lat=lat, lon=lon, label=label)

    links = defaultdict(list)
    for row in rows(feed / "pathways.txt"):
        a, b = row["from_stop_id"], row["to_stop_id"]
        if a not in parents or parents[a] != parents.get(b):
            continue
        links[a].append(b)
        if row["is_bidirectional"] == "1":
            links[b].append(a)

    for platform in platforms:
        found, queue, seen = [], [platform], {platform}
        for node in queue:
            for other in links.get(node, ()):
                if other in seen:
                    continue
                seen.add(other)
                if other in exits:
                    found.append(exits[other])
                elif other in junctions:
                    queue.append(other)
        if found:
            yield "de_" + platform, found


if __name__ == "__main__":
    json.dump(dict(station_exits(Path(sys.argv[1]))), sys.stdout, ensure_ascii=False)
