#!/usr/bin/env python3
"""Joins GTFS files of one publisher that follow each other into one, each for its own days.

    transit-join-days.py OUT.gtfs.zip FILE.zip:YYYYMMDD:YYYYMMDD…

For a publisher whose files are for some days and have those in the name (`days:` in transit-feeds.py).
On each day only the trips of one file run: of those with the day in their name the one that starts last,
and of those the one that ends last. Where the next file is there already, tomorrow has departures too.
A day that no name has belongs to the file before it, whose timetable can go on longer than its name says.
On the days before its name the first FILE, today's, keeps the trips it has: those of the night in which it begins.

The files share the ids of stops, lines and trips. A trip that is the same in two files is there once
and keeps its id, by which the live data names it. One that differs gets another id in the later file
(so it has no live data until that file is the current one). Exit 1 with a word about it when a file isn't
whole or they don't fit together: a table this doesn't know, a trip without a line, stops or proper times,
an id twice, or one that means another line or stop, or a day without trips that another file has too. The
caller then takes today's file alone.

The same files give the same zip, dated like the newest table in them.
"""

import collections
import csv
import datetime as dt
import functools
import hashlib
import io
import math
import re
import resource
import sys
import zipfile
import zlib

KNOWN = {"agency.txt", "calendar.txt", "calendar_dates.txt", "feed_info.txt", "routes.txt", "shapes.txt",
         "stops.txt", "stop_times.txt", "trips.txt"}
NEEDED = {"agency.txt", "routes.txt", "stops.txt", "stop_times.txt", "trips.txt"}
# what makes a line another one. (Poznań's route_desc lists the ways of the trips in the file)
LINE = ("agency_id", "route_short_name", "route_type")
# a stop that moved further than this isn't the same any more
MOVED_M = 300
# (Poznań's take 0.1 GB. More than this is no timetable for some days)
MEMORY = 4 << 30
TIME = re.compile(r"\d{1,3}:[0-5]\d:[0-5]\d")


class Table:
    """A table's rows as lists, with its header. Without blanks around the values, as the import reads them."""

    def __init__(self, z, name, trim=True):
        self.header, self.rows = [], iter(())
        if name in z.namelist():
            self.rows = csv.reader(io.TextIOWrapper(z.open(name), "utf-8-sig", newline=""))
            if trim:
                self.rows = ([c.strip() for c in r] for r in self.rows)
            self.header = next(self.rows, [])

    def dicts(self):
        return (dict(zip(self.header, r)) for r in self.rows if r)


def day(s):
    return dt.datetime.strptime(s, "%Y%m%d").date()


def calendar_days(z):
    """The first and the last day in a file's calendars, if they have any."""
    found = {day(c[k]) for c in Table(z, "calendar.txt").dicts() for k in ("start_date", "end_date")}
    found |= {day(c["date"]) for c in Table(z, "calendar_dates.txt").dicts()}
    return [min(found), max(found)] if found else []


def services(z, counts):
    """The days of each service, of those in `counts`."""
    on = collections.defaultdict(set)
    for c in Table(z, "calendar.txt").dicts():
        first, last, _ = day(c["start_date"]), day(c["end_date"]), on[c["service_id"]]
        for d in counts:
            if not first <= d <= last:
                continue
            if c[d.strftime("%A").lower()] == "1":
                on[c["service_id"]].add(d)
    for c in Table(z, "calendar_dates.txt").dicts():
        (on[c["service_id"]].add if c["exception_type"] == "1" else on[c["service_id"]].discard)(day(c["date"]))
    return {s: frozenset(d for d in days if d in counts) for s, days in on.items()}


def complete(z, counts, named, shared):
    """Raises ValueError when a file isn't a whole timetable for the days on which it counts. On one of those
    in its name it must have trips (`named`), and on all that are `shared` with another file: that one's don't run then."""
    names = {n for n in z.namelist() if not n.endswith("/")}
    if more := {n for n in names if n.lower().endswith(".txt")} - KNOWN:
        raise ValueError(f"tables to join that this doesn't know: {' '.join(sorted(more))}")
    if missing := NEEDED - names:
        raise ValueError(f"no complete timetable: {' '.join(sorted(missing))} missing")
    raw = collections.defaultdict(set)
    for name in sorted(names & KNOWN):
        t = Table(z, name, trim=False)
        cols = [(i, c.strip()) for i, c in enumerate(t.header) if c.strip().endswith("_id")]
        for r in t.rows:
            for i, c in cols:
                if i < len(r):
                    raw[c].add(r[i])
    for c, values in raw.items():
        if len({v.strip() for v in values}) < len(values):
            raise ValueError(f"values of {c} that only differ in blanks")
    ids = {}
    for name, key in (("routes.txt", "route_id"), ("stops.txt", "stop_id"), ("trips.txt", "trip_id")):
        ids[key] = set()
        for r in Table(z, name).dicts():
            if r[key] in ids[key]:
                raise ValueError(f"{key} {r[key]} is there twice")
            ids[key].add(r[key])
    on, runs = services(z, counts), set()
    for r in Table(z, "trips.txt").dicts():
        if r["route_id"] not in ids["route_id"]:
            raise ValueError(f"trip {r['trip_id']} has no line")
        if r["service_id"] not in on:
            raise ValueError(f"trip {r['trip_id']} has no days")
        runs |= on[r["service_id"]]
    if not runs & named:
        raise ValueError("none of its trips runs on its days")
    if without := sorted(shared - runs):
        raise ValueError(f"no trips on {without[0]}, a day that another file has too")
    t = Table(z, "stop_times.txt")
    trip, stop, seq, arr, dep = map(t.header.index, ("trip_id", "stop_id", "stop_sequence", "arrival_time", "departure_time"))
    ends = {}  # each trip's first and last stop: (its place, whether it has both times)
    for r in t.rows:
        if not r:
            continue
        if r[trip] not in ids["trip_id"]:
            raise ValueError(f"times of a trip that isn't there: {r[trip]}")
        if r[stop] not in ids["stop_id"] or not r[seq].isdecimal() or any(r[i] and not TIME.fullmatch(r[i]) for i in (arr, dep)):
            raise ValueError(f"trip {r[trip]} has a stop or time that is none: {','.join(r)[:80]}")
        call = int(r[seq]), bool(r[arr] and r[dep])
        first, last = ends.get(r[trip], (call, call))
        ends[r[trip]] = min(first, call), max(last, call)
    for i in sorted(ids["trip_id"]):
        first, last = ends.get(i, ((0, False), (0, False)))
        if first[0] == last[0] or not first[1] or not last[1]:
            raise ValueError(f"trip {i} has no first or last stop with a time")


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
    """files: (path, first day, last day) of each, today's first."""
    zips = [zipfile.ZipFile(path) for path, _, _ in files]
    counts, shared = [set() for _ in files], set()  # the days on which each file counts, and those of several
    limits = [d for f in files for d in f[1:]] + [d for z in zips for d in calendar_days(z)]
    every = [min(limits) + dt.timedelta(days=i) for i in range((max(limits) - min(limits)).days + 1)]
    on = services(zips[0], {d for d in every if d < files[0][1]})
    night = set().union(*(on.get(t["service_id"], ()) for t in Table(zips[0], "trips.txt").dicts()))
    for d in every:
        if d in night:
            counts[0].add(d)
        elif having := [(first, last, n) for n, (_, first, last) in enumerate(files) if first <= d <= last]:
            counts[max(having)[2]].add(d)
            if len(having) > 1:
                shared.add(d)
        elif before := [(last, first, n) for n, (_, first, last) in enumerate(files) if last < d]:
            counts[max(before)[2]].add(d)
        else:
            counts[min((first, last, n) for n, (_, first, last) in enumerate(files))[2]].add(d)
    for z, ds, (_, first, last) in zip(zips, counts, files):
        complete(z, ds, {d for d in ds if first <= d <= last}, ds & shared)

    # The ids: the first file to have one keeps it, another content under it gets its own.
    first_with, own = {}, []  # (kind, id, content) → its id in the joined file; per file {(kind, id): that}
    # (an id of ours mustn't be a publisher's in any of the files: live data would name the wrong trip)
    theirs = {(kind, r[key]) for z in zips for kind, name, key in (("trip", "trips.txt", "trip_id"), ("shape", "shapes.txt", "shape_id"))
              for r in Table(z, name).dicts()}
    taken, ours = set(), 0
    for z in zips:
        mine, new = {}, []

        def name(kind, i, content):
            nonlocal ours
            if (kind, i, content) not in first_with:
                n, free = 1, i
                while (kind, free) in taken or n > 1 and (kind, free) in theirs:
                    n, free = n + 1, f"{i}~{n + 1}"
                taken.add((kind, free))
                ours += kind == "trip" and n > 1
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
    days, stamp, union = {}, (1980, 1, 1, 0, 0, 0), functools.cache(frozenset.union)
    for n, z in enumerate(zips):
        on, none = services(z, counts[n]), frozenset()
        for r in Table(z, "trips.txt").dicts():
            i = own[n][0]["trip", r["trip_id"]]
            days[i] = union(days.get(i, none), on.get(r["service_id"], none))
        stamp = max(stamp, *(i.date_time for i in z.infolist()))
    service = {ds: f"d{n}" for n, ds in enumerate(sorted({d for d in days.values() if d}, key=sorted), 1)}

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
                    yield {**r, "trip_id": mine[i], "service_id": service[days[mine[i]]],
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
        write("routes.txt", once("route_id", lambda a, b: all((a.get(c) or "") == (b.get(c) or "") for c in LINE)))
        write("trips.txt", trips)
        write("stop_times.txt", parts("trip", "trip_id"))
        write("shapes.txt", parts("shape", "shape_id"))
        info = zipfile.ZipInfo("calendar_dates.txt", stamp)
        info.compress_type, info.external_attr = zipfile.ZIP_DEFLATED, 0o644 << 16
        to.writestr(info, "service_id,date,exception_type\n" + "".join(
            f"{name},{d:%Y%m%d},1\n" for ds, name in service.items() for d in sorted(ds)))
    print(f"{len(files)} files joined: {sum(map(bool, days.values()))} trips, "
          f"{ours} of them under an id of ours")


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_AS, (MEMORY, MEMORY))
    try:
        join(sys.argv[1], [(p, day(a), day(b)) for p, a, b in (f.rsplit(":", 2) for f in sys.argv[2:])])
    except (ValueError, KeyError, IndexError, MemoryError, NotImplementedError, RuntimeError, OSError, EOFError, zlib.error,
            zipfile.BadZipFile, csv.Error) as e:
        raise SystemExit(f"{e}" if isinstance(e, ValueError) else repr(e)) from e
