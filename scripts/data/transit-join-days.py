#!/usr/bin/env python3
"""Joins GTFS files of one publisher that follow each other into one, each for its own days.

    transit-join-days.py OUT.gtfs.zip FILE.zip:YYYYMMDD:YYYYMMDD…

For a publisher whose files are for some days and have those in the name (`days:` in transit-feeds.py).
On each day only the trips of one file run: of those with the day in their name the one that starts last,
and of those the one that ends last. Where the next file is there already, tomorrow has departures too.

The files share the ids of stops, lines and trips. A trip that is the same in two files is there once
and keeps its id, by which the live data names it. One that differs gets another id in the later file
(so it has no live data until that file is the current one). Exit 1 with a word about it when the files
don't fit together: a table this doesn't know, or an id that means another line or stop.

The same files give the same zip, dated like the newest table in them.
"""

import collections
import csv
import datetime as dt
import hashlib
import io
import math
import sys
import zipfile

KNOWN = {"agency.txt", "calendar.txt", "calendar_dates.txt", "feed_info.txt", "routes.txt", "shapes.txt",
         "stops.txt", "stop_times.txt", "trips.txt"}
# what makes a line another one. (Poznań's route_desc lists the ways of the trips in the file)
LINE = ("agency_id", "route_short_name", "route_type")
# a stop that moved further than this isn't the same any more
MOVED_M = 300


class Table:
    """A table's rows as lists, with its header."""

    def __init__(self, z, name):
        self.header, self.rows = [], iter(())
        if name in z.namelist():
            self.rows = csv.reader(io.TextIOWrapper(z.open(name), "utf-8-sig", newline=""))
            self.header = [c.strip() for c in next(self.rows, [])]

    def dicts(self):
        return (dict(zip(self.header, r)) for r in self.rows if r)


def day(s):
    return dt.datetime.strptime(s, "%Y%m%d").date()


def services(z):
    """The days of each service."""
    on = collections.defaultdict(set)
    for c in Table(z, "calendar.txt").dicts():
        d, last = day(c["start_date"]), day(c["end_date"])
        while d <= last:
            if c[d.strftime("%A").lower()] == "1":
                on[c["service_id"]].add(d)
            d += dt.timedelta(days=1)
    for c in Table(z, "calendar_dates.txt").dicts():
        (on[c["service_id"]].add if c["exception_type"] == "1" else on[c["service_id"]].discard)(day(c["date"]))
    return on


def contents(z, name, key, skip=()):
    """What is in the rows of each id, as a hash: the columns by name, as their order may differ."""
    t, found = Table(z, name), collections.defaultdict(hashlib.sha256)
    at = t.header.index(key) if key in t.header else None
    cols = sorted((c, i) for i, c in enumerate(t.header) if c not in (key, *skip))
    for r in t.rows:
        if r:
            found[r[at]].update(repr([(c, r[i]) for c, i in cols if i < len(r) and r[i]]).encode())
    return {k: h.digest() for k, h in found.items()}


def metres(a, b):
    (y1, x1), (y2, x2) = ((float(s["stop_lat"]), float(s["stop_lon"])) for s in (a, b))
    return math.hypot(y1 - y2, (x1 - x2) * math.cos(math.radians(y1))) * 111_195


def join(out, files):
    """files: (path, first day, last day) of each."""
    zips = [zipfile.ZipFile(path) for path, _, _ in files]
    for z in zips:
        if more := {n for n in z.namelist() if n.endswith(".txt")} - KNOWN:
            raise ValueError(f"tables to join that this doesn't know: {' '.join(sorted(more))}")

    def runs(n, d):
        having = [(first, last, i) for i, (_, first, last) in enumerate(files) if first <= d <= last]
        return bool(having) and max(having)[2] == n

    # The ids: the first file to have one keeps it, another content under it gets its own.
    first_with, own = {}, []  # (kind, id, content) → its id in the joined file; per file {(kind, id): that}
    taken = set()
    for z in zips:
        mine, new = {}, []

        def name(kind, i, content):
            if (kind, i, content) not in first_with:
                n, free = 1, i
                while (kind, free) in taken:
                    n, free = n + 1, f"{i}~{n + 1}"
                taken.add((kind, free))
                first_with[kind, i, content] = free
                new.append((kind, i))
            mine[kind, i] = first_with[kind, i, content]

        for i, content in contents(z, "shapes.txt", "shape_id").items():
            name("shape", i, content)
        times = contents(z, "stop_times.txt", "trip_id")
        t = Table(z, "trips.txt")
        for r in t.dicts():
            shape = mine.get(("shape", r.get("shape_id", "")), "")
            rest = sorted((k, v) for k, v in r.items() if k not in ("trip_id", "service_id", "shape_id") and v)
            name("trip", r["trip_id"], (repr(rest), shape, times.get(r["trip_id"])))
        own.append((mine, set(new)))

    # A trip's days: those of its service in each file it is in, where that file counts.
    days, stamp = collections.defaultdict(set), (1980, 1, 1, 0, 0, 0)
    for n, z in enumerate(zips):
        on = {s: {d for d in ds if runs(n, d)} for s, ds in services(z).items()}
        for r in Table(z, "trips.txt").dicts():
            days[own[n][0]["trip", r["trip_id"]]] |= on.get(r["service_id"], set())
        stamp = max(stamp, *(i.date_time for i in z.infolist()))
    service = {ds: f"d{n}" for n, ds in enumerate(sorted({frozenset(d) for d in days.values() if d}, key=sorted), 1)}

    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as to:

        def write(name, rows_of):
            """One table: the columns of all files, and the rows (as dicts) that rows_of gives for each file."""
            header = list(dict.fromkeys(c for z in zips for c in Table(z, name).header))
            if not header:
                return
            info = zipfile.ZipInfo(name, stamp)
            info.compress_type, info.external_attr = zipfile.ZIP_DEFLATED, 0o644 << 16
            with to.open(info, "w", force_zip64=True) as raw, io.TextIOWrapper(raw, "utf-8", newline="") as f:
                w = csv.DictWriter(f, header, restval="", lineterminator="\n")
                w.writeheader()
                for n, z in enumerate(zips):
                    w.writerows(rows_of(n, Table(z, name)))

        def once(key, same):
            seen = {}

            def rows(_, table):
                for r in table.dicts():
                    if (i := r.get(key, "")) not in seen:
                        seen[i] = r
                        yield r
                    elif not same(seen[i], r):
                        raise ValueError(f"{key} {i} is another one in the next file")
            return rows

        def trips(n, table):
            mine, new = own[n]
            for r in table.dicts():
                i = "trip", r["trip_id"]
                if i in new and days[mine[i]]:
                    yield {**r, "trip_id": mine[i], "service_id": service[frozenset(days[mine[i]])],
                           **({"shape_id": mine.get(("shape", r["shape_id"]), "")} if "shape_id" in r else {})}

        def parts(kind, key):
            def rows(n, table):
                mine, new = own[n]
                for r in table.dicts():
                    i = kind, r[key]
                    if i in new and (kind != "trip" or days[mine[i]]):
                        yield {**r, key: mine[i]}
            return rows

        write("agency.txt", once("agency_id", lambda a, b: a.get("agency_timezone") == b.get("agency_timezone")))
        write("stops.txt", once("stop_id", lambda a, b: a.get("parent_station", "") == b.get("parent_station", "")
                                and metres(a, b) <= MOVED_M))
        write("routes.txt", once("route_id", lambda a, b: all(a.get(c) == b.get(c) for c in LINE)))
        write("trips.txt", trips)
        write("stop_times.txt", parts("trip", "trip_id"))
        write("shapes.txt", parts("shape", "shape_id"))
        info = zipfile.ZipInfo("calendar_dates.txt", stamp)
        info.compress_type, info.external_attr = zipfile.ZIP_DEFLATED, 0o644 << 16
        to.writestr(info, "service_id,date,exception_type\n" + "".join(
            f"{name},{d:%Y%m%d},1\n" for ds, name in service.items() for d in sorted(ds)))
    print(f"{len(files)} files joined: {sum(map(bool, days.values()))} trips, "
          f"{sum('~' in i for kind, i in taken if kind == 'trip')} of them under an id of ours")


if __name__ == "__main__":
    try:
        join(sys.argv[1], [(p, day(a), day(b)) for p, a, b in (f.rsplit(":", 2) for f in sys.argv[2:])])
    except (ValueError, KeyError, IndexError, zipfile.BadZipFile, csv.Error) as e:
        raise SystemExit(f"{e}" if isinstance(e, ValueError) else repr(e)) from e
