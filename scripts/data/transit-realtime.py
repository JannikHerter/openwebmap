"""Lookups for the realtime relay, from exactly the feeds prepared for MOTIS."""
import collections
import csv
import datetime as dt
import io
import json
from pathlib import Path
import runpy
import sqlite3
import sys
from zoneinfo import ZoneInfo

gtfs = runpy.run_path(str(Path(__file__).with_name("transit-prepare-feed.py")))


def lines(db, tag, source, adapter):
    # Other operators in Luxembourg also have a line 6. Only AVL's notices apply.
    ids = collections.defaultdict(set)
    for r in gtfs["read_rows"](source, "routes.txt"):
        if adapter == "avl" and r["agency_id"] != "6":
            continue
        ids[r["route_short_name"].strip()].add(r["route_id"])
    db.executemany("INSERT INTO lines VALUES (?, ?, ?)",
                   ((tag, name, next(iter(routes))) for name, routes in ids.items() if name and len(routes) == 1))


def seconds(value):
    h, m, s = map(int, value.split(":"))
    return h * 3600 + m * 60 + s


def trips(db, tag, source, names, first):
    # Three days cover a skipped daily import. GTFS times count from local noon
    # minus 12 hours, also when the clocks change.
    zone = ZoneInfo(next(gtfs["read_rows"](source, "agency.txt"))["agency_timezone"].strip())
    days = gtfs["service_days"](source, names, first, first + dt.timedelta(days=2))
    runs = {s: json.dumps({d.strftime("%Y%m%d"): int(dt.datetime.combine(d, dt.time(12), zone).timestamp()) - 43200
                           for d in sorted(dates)}, separators=(",", ":")) for s, dates in days.items() if dates}
    routes = {r["trip_id"]: (r["route_id"], runs[r["service_id"]]) for r in gtfs["read_rows"](source, "trips.txt")
              if r["service_id"] in runs}
    calls = collections.defaultdict(list)
    with source.open("stop_times.txt") as raw:
        rows = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig"))
        head = [k.strip() for k in next(rows)]
        trip, seq, stop, arr, dep = map(head.index, ("trip_id", "stop_sequence", "stop_id", "arrival_time", "departure_time"))
        for r in rows:
            if r and (t := r[trip].strip()) in routes and r[arr].strip() and r[dep].strip():
                calls[t].append((int(r[seq]), r[stop].strip(), seconds(r[arr]), seconds(r[dep])))
    db.executemany("INSERT INTO trips VALUES (?, ?, ?, ?, ?)",
                   ((tag, t, *routes[t], json.dumps(sorted(stops), separators=(",", ":"))) for t, stops in calls.items()))


def build(root, first):
    feeds = json.loads((root / "data/gtfsrt-feeds.json").read_text())
    with sqlite3.connect(root / "data/gtfsrt.sqlite") as db:
        db.execute("CREATE TABLE lines (feed, name, route, PRIMARY KEY (feed, name)) WITHOUT ROWID")
        db.execute("CREATE TABLE trips (feed, trip, route, days, calls, PRIMARY KEY (feed, trip))")
        db.execute("CREATE TABLE versions (feed PRIMARY KEY, version)")
        # A timetable can have separate adapters for trip updates and alerts.
        adapters = {(f["id"].rsplit("-", 1)[0], f["adapter"]) for f in feeds if f.get("adapter")}
        for tag, adapter in sorted(adapters):
            folder = root / "feeds" / tag
            source = gtfs["Folder"](folder)
            try:
                with db:
                    if adapter == "delfi":
                        info = next(gtfs["read_rows"](source, "feed_info.txt"))
                        db.execute("INSERT INTO versions VALUES (?, ?)", (tag, info["feed_version"]))
                    elif adapter in ("pid", "avl"):
                        lines(db, tag, source, adapter)
                    elif adapter in ("calls", "renfe", "running", "renumbered"):
                        trips(db, tag, source, {p.name for p in folder.iterdir()}, first)
            except (OSError, KeyError, ValueError, StopIteration, IndexError, csv.Error, sqlite3.Error) as e:
                print(f"    {tag}: no realtime index: {e}", file=sys.stderr)
        print("    realtime:", db.execute("SELECT COUNT(*) FROM trips").fetchone()[0], "trips,",
              db.execute("SELECT COUNT(*) FROM lines").fetchone()[0], "line names")


if __name__ == "__main__":
    build(Path(sys.argv[1]), dt.date.fromisoformat(sys.argv[2]))
