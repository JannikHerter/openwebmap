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


def stop_times(source, routes, complete=False):
    calls = collections.defaultdict(list)
    with source.open("stop_times.txt") as raw:
        rows = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig"))
        head = [k.strip() for k in next(rows)]
        trip, seq, stop, arr, dep = map(head.index, ("trip_id", "stop_sequence", "stop_id", "arrival_time", "departure_time"))
        for r in rows:
            if r and (t := r[trip].strip()) in routes:
                if not r[arr].strip() or not r[dep].strip():
                    if complete:
                        routes.pop(t)
                        calls.pop(t, None)
                    continue
                calls[t].append((int(r[seq]), r[stop].strip(), seconds(r[arr]), seconds(r[dep])))
    return calls


def foli_routes(source):
    # Fintraffic assigns new ids. Its separate Föli / Seutu+ agency is not this feed.
    agency, = [r["agency_id"] for r in gtfs["read_rows"](source, "agency.txt")
               if r["agency_name"] == "FÖLI Turun seudun joukkoliikenne" and r["agency_timezone"] == "Europe/Helsinki"]
    return {r["route_id"]: (r["route_short_name"], r["route_long_name"])
            for r in gtfs["read_rows"](source, "routes.txt") if r["agency_id"] == agency and r["route_type"] == "3"}


def foli_lines(db, tag, source):
    routes = foli_routes(source)
    counts = collections.Counter(routes.values())
    db.executemany("INSERT INTO lines VALUES (?, ?, ?)",
                   ((tag, json.dumps(names, ensure_ascii=False, separators=(",", ":")), rid)
                    for rid, names in routes.items() if all(names) and counts[names] == 1))


def foli_runs(db, tag, source, names, first):
    # SIRI gives an absolute departure, including for e.g. yesterday's 25:10.
    # Look up only that departure, not every Finnish trip in the relay worker.
    routes = foli_routes(source)
    zone = ZoneInfo("Europe/Helsinki")
    days = gtfs["service_days"](source, names, first - dt.timedelta(days=1), first + dt.timedelta(days=2))
    trips = {r["trip_id"]: (r["route_id"], r["direction_id"], days[r["service_id"]])
             for r in gtfs["read_rows"](source, "trips.txt")
             if r["route_id"] in routes and days.get(r["service_id"])}
    codes = {r["stop_id"]: r["stop_code"] for r in gtfs["read_rows"](source, "stops.txt")}
    for trip, calls in stop_times(source, trips, complete=True).items():
        route, direction, dates = trips[trip]
        calls.sort()
        if len(calls) < 2 or len({c[0] for c in calls}) != len(calls) or not all(codes.get(c[1]) for c in calls):
            continue
        for day in dates:
            zero = int(dt.datetime.combine(day, dt.time(12), zone).timestamp()) - 43200
            stops = [(n, stop, codes[stop], zero + arr, zero + dep) for n, stop, arr, dep in calls]
            db.execute("INSERT INTO foli_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                       (tag, routes[route][0], stops[0][2], stops[0][4], trip, day.strftime("%Y%m%d"),
                        route, direction, json.dumps(stops, separators=(",", ":"))))


def trips(db, tag, source, names, first):
    # Three days cover a skipped daily import. GTFS times count from local noon
    # minus 12 hours, also when the clocks change.
    zone = ZoneInfo(next(gtfs["read_rows"](source, "agency.txt"))["agency_timezone"].strip())
    days = gtfs["service_days"](source, names, first, first + dt.timedelta(days=2))
    runs = {s: json.dumps({d.strftime("%Y%m%d"): int(dt.datetime.combine(d, dt.time(12), zone).timestamp()) - 43200
                           for d in sorted(dates)}, separators=(",", ":")) for s, dates in days.items() if dates}
    routes = {r["trip_id"]: (r["route_id"], runs[r["service_id"]]) for r in gtfs["read_rows"](source, "trips.txt")
              if r["service_id"] in runs}
    calls = stop_times(source, routes)
    db.executemany("INSERT INTO trips VALUES (?, ?, ?, ?, ?)",
                   ((tag, t, *routes[t], json.dumps(sorted(stops), separators=(",", ":"))) for t, stops in calls.items()))


def build(root, first):
    feeds = json.loads((root / "data/gtfsrt-feeds.json").read_text())
    with sqlite3.connect(root / "data/gtfsrt.sqlite") as db:
        db.execute("CREATE TABLE lines (feed, name, route, PRIMARY KEY (feed, name)) WITHOUT ROWID")
        db.execute("CREATE TABLE trips (feed, trip, route, days, calls, PRIMARY KEY (feed, trip))")
        db.execute("CREATE TABLE versions (feed PRIMARY KEY, version)")
        db.execute("CREATE TABLE foli_runs (feed, line, origin, departure, trip, date, route, direction, calls)")
        db.execute("CREATE INDEX foli_departures ON foli_runs (feed, line, origin, departure)")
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
                    elif adapter == "foli-alerts":
                        foli_lines(db, tag, source)
                    elif adapter == "foli":
                        foli_runs(db, tag, source, {p.name for p in folder.iterdir()}, first)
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
