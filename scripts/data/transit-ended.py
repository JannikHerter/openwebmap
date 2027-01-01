#!/usr/bin/env python3
"""The stops whose timetable ends: many publishers put next year's file up late, and until then the apps
would say "no departures" for a whole city (docs/data-sources/transit.md#timetables-that-have-ended).

    transit-ended.py FEEDS OUT.sqlite FIRST_DAY DAYS DATASET… <OPTIONS

FEEDS has the publishers' files as they were downloaded, not what MOTIS gets: that has no trips of last
month, and without them nobody knows that there were any. OPTIONS are the lines "id|--drop-agency|name" of
transit-feeds.sh: operators and lines that another feed has.

**A file has ended** on the first day from which on it has less than a quarter of the trips it had in the two weeks
before, on no day until its very end. Not the last day it names: some go on for months without a trip, or
with a handful, and one that has only trains left has lost the city's buses. A break after which the trips come
back is none, whatever its length: school holidays, a ferry in winter.
It can end in steps: Milan's trams first, the metro four days later. Then each stop has the day of its own.

**A stop is told** of a kind of vehicle only if it had departures in the last week before, has less than half of them on
every day after, and never had a week without any since the file begins. So not a stop of school buses, one that a
season's line called at, or one that closed on a day when the rest of the file ran as usual.
"""

import collections
import concurrent.futures
import csv
import datetime as dt
import importlib.util
import math
import os
import sqlite3
import statistics
import sys
import zipfile
import zlib
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("prepare_feed", os.path.join(HERE, "transit-prepare-feed.py"))
gtfs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gtfs)

# The two weeks before that the days after are compared with
BEFORE = 14
# What is left of the trips, at most, and of a stop's departures
FEED_LEFT = 1 / 4
STOP_LEFT = 1 / 2
# So many days in a row without a trip are a break: a stop that had one can have another
BREAK = 7
# What a day usually has: the middle of what the same day of so many weeks before had
WEEKS = 4
# After so long nobody knows whether there is still something to miss
FORGET = 90
# How far a file is read, before the import and after it
BACK, AHEAD = 400, 400
# On a file's last day, the night's last trips leave after midnight
NIGHT_H = 3
# The kinds of vehicles, as bits (apps/transit/src/ended.ts has the same)
KINDS = ("train", "subway", "tram", "bus", "ferry", "plane", "cable")


def kind(route_type):
    """The kind of vehicle of a GTFS route_type, as MOTIS and the apps group them."""
    try:
        n = int(route_type)
    except (TypeError, ValueError):
        return "bus"
    basic = {0: "tram", 1: "subway", 2: "train", 3: "bus", 4: "ferry", 5: "cable", 6: "cable", 7: "cable", 11: "bus", 12: "train"}
    if n in (403, 404):
        return "train"  # (suburban ones, to MOTIS)
    groups = {1: "train", 2: "bus", 3: "train", 4: "subway", 5: "subway", 6: "subway", 7: "bus", 8: "bus", 9: "tram",
              10: "ferry", 11: "plane", 12: "ferry", 13: "cable", 14: "cable"}
    return basic.get(n) or groups.get(n // 100, "bus")


def services(z, names, first, length):
    """The days of each service as a number: bit i is the day `first` + i. (Sets of days, as the import's other
    scripts have them, take minutes for two years of Germany's.) And up to which day the file's calendar goes."""
    covers, on, week = 0, {}, [sum(1 << i for i in range((w - first.weekday()) % 7, length, 7)) for w in range(7)]
    if "calendar.txt" in names:
        for r in gtfs.read_rows(z, "calendar.txt"):
            a, b = (gtfs.gtfs_date(r["start_date"]) - first).days, (gtfs.gtfs_date(r["end_date"]) - first).days + 1
            a, b = max(a, 0), min(b, length)
            covers = max(covers, b)
            days = 0
            for w, name in enumerate(gtfs.WEEKDAYS):
                if r.get(name, "0").strip() == "1":
                    days |= week[w]
            on[r["service_id"]] = on.get(r["service_id"], 0) | (days & ((1 << b) - (1 << a)) if a < b else 0)
    if "calendar_dates.txt" in names:
        dates = {}
        for r in gtfs.read_rows(z, "calendar_dates.txt"):
            if (day := dates.get(r["date"])) is None:
                day = dates[r["date"]] = (gtfs.gtfs_date(r["date"]) - first).days
            if 0 <= day < length:
                was = on.get(r["service_id"], 0)
                on[r["service_id"]] = was | 1 << day if r["exception_type"].strip() == "1" else was & ~(1 << day)
    return {k: v for k, v in on.items() if v}, covers


def days_of(mask):
    while mask:
        low = mask & -mask
        yield low.bit_length() - 1
        mask ^= low


def per_day(counts, masks, length):
    """How many run on each day, of `counts` by route and service."""
    out = [0] * length
    for (_, service), n in counts.items():
        for day in days_of(masks[service]):
            out[day] += n
    return out


def weeks_before(day, begin, until):
    """The same day of the weeks before `day`, from `begin` to before `until`."""
    return [d for d in range(day - 7, day - 7 * WEEKS - 1, -7) if begin <= d < until]


def ends_of(count, masks, length, lo, hi, covers):
    """[(day, trips)]: the days in [lo, hi] from which on the file has ended, or what the step before had left of
    it, and the trips of each day (`trips`) of the routes that were left. None if it goes on."""
    ends, trips, at = [], per_day(count, masks, length), 0
    while (at := end_of(trips, lo, hi, at, covers)) is not None:
        ends.append((at, trips))
        lo = at + 1
        # (else the trams that ended last week make every day of the buses look like an exception)
        left = {route for route, s in count if masks[s] >> at}
        trips = per_day({k: n for k, n in count.items() if k[0] in left}, masks, length)
    return ends


def begin_of(trips, until):
    """From when on the days before `until` show what is usual. Prague's file has only a few trips of the days that
    are over."""
    most = max(trips[max(0, until - BEFORE):until])
    return next((i for i, n in enumerate(trips) if n and n >= most * FEED_LEFT), 0)


def end_of(trips, lo, hi, since, covers):
    """The first one after the step `since`, a day as an index into `trips`."""
    # (the most on any day from here on)
    rest = [0] * (len(trips) + 1)
    for i in range(len(trips) - 1, -1, -1):
        rest[i] = max(trips[i], rest[i + 1])
    for i in range(max(since + 1, lo - BREAK), min(hi, len(trips)) + 1):
        if rest[i] >= max(trips[max(since, i - BEFORE):i]) * FEED_LEFT:
            continue
        # A file's last Sunday can have less than a quarter of a Friday's trips, or none. It is a Sunday like those before
        end, begin = i, begin_of(trips, i)
        while end < min(i + BREAK, len(trips)):
            weeks = weeks_before(end, begin, i)
            # (without a week to compare with: a day its calendar has on purpose)
            if trips[end] < statistics.median_low(trips[d] for d in weeks) / 2 if weeks else end >= covers:
                break
            end += 1
        return end if lo <= end <= hi else None
    return None


def had_break(mask):
    """Whether there are BREAK days in a row without a trip between the first and the last one."""
    while mask:
        mask >>= (mask & -mask).bit_length() - 1  # (days without)
        ones = (~mask & (mask + 1)).bit_length() - 1  # (then days with)
        mask >>= ones
        if mask and (mask & -mask).bit_length() - 1 >= BREAK:
            return True
    return False


def closed(mask, trips, at):
    """Whether a stop with departures on the days of `mask` lost them before the file ended on day `at`: it
    has none on a day when it used to, and the file ran as usual."""
    begin = begin_of(trips, at)
    for day in range(mask.bit_length(), at):
        weeks = weeks_before(day, begin, at)
        used_to = sum(mask >> d & 1 for d in weeks) * 2 >= len(weeks)
        if weeks and used_to and trips[day] >= statistics.median_low(trips[d] for d in weeks) / 2:
            return True
    return False


def ended(path, first_day, days, drop=(), only=(), lines=()):
    """[{"day", "at", "stops": [(lat, lon, departures a day, kinds, whether some arrive)]}] for each step in which a file ends."""
    with zipfile.ZipFile(path) as z:
        names = {i.filename for i in z.infolist()}
        begin = first_day - dt.timedelta(days=BACK)
        length = BACK + AHEAD
        masks, covers = services(z, names, begin, length)
        left_out = gtfs.routes_left_out(z, drop, only, lines) if drop or only or lines else set()
        count = collections.Counter((r.get("route_id"), r["service_id"]) for r in gtfs.read_rows(z, "trips.txt")
                                    if r.get("route_id") not in left_out and r.get("service_id") in masks)
        ends = ends_of(count, masks, length, BACK - FORGET, BACK + days, covers)
        if not ends:
            return []
        # (of all its days only the two weeks before and the few after count from here on)
        start = max(0, ends[0][0] - BEFORE)
        used = {s for _, s in count}
        near = {k: [start + d for d in days_of(v >> start)] for k, v in masks.items() if k in used and v >> start}
        kinds = {r["route_id"]: 1 << KINDS.index(kind(r.get("route_type"))) for r in gtfs.read_rows(z, "routes.txt")}
        # (only now: the ids of a country's trips take a gigabyte)
        rides, same = {}, {}
        for r in gtfs.read_rows(z, "trips.txt"):
            if r.get("route_id") not in left_out and r.get("service_id") in masks:
                ride = (kinds.get(r.get("route_id"), 0), r["service_id"])
                rides[r["trip_id"]] = same.setdefault(ride, ride)
        calls, arrives = {}, {}
        with z.open("stop_times.txt") as src:
            head = gtfs.header(src.readline())
            trip, stop = head.index("trip_id"), head.index("stop_id")
            on, off = (head.index(c) if c in head else None for c in ("pickup_type", "drop_off_type"))
            last = max(trip, stop, on or 0, off or 0) + 1
            for line in src:
                c = gtfs.fields(line) if b'"' in line else line.decode("utf-8", "replace").rstrip("\r\n").split(",", last)
                if len(c) < last:
                    continue
                # (where one can only get off, there was no departure to miss)
                if on is not None and c[on].strip() == "1":
                    continue
                if ride := rides.get(c[trip].strip()):
                    calls.setdefault(c[stop].strip(), collections.Counter())[ride] += 1
                    if off is not None and c[off].strip() != "1":
                        arrives.setdefault(c[stop].strip(), set()).add(ride)
        rows = {at: [] for at, _ in ends}
        for r in gtfs.read_rows(z, "stops.txt"):
            n = calls.get((r.get("stop_id") or "").strip())
            try:
                lat, lon = float(r["stop_lat"]), float(r["stop_lon"])
            except (KeyError, TypeError, ValueError):
                continue
            if not n or not (math.isfinite(lat) and math.isfinite(lon)) or lat == lon == 0:
                continue
            # (each kind for itself: whoever asks for trains doesn't miss the buses)
            for what in {k for k, _ in n}:
                mask, daily = 0, collections.Counter()
                for (k, s), times in n.items():
                    if k != what:
                        continue
                    mask |= masks[s]
                    for d in near.get(s, ()):
                        daily[d] += times
                for at, trips in ends:
                    before = mask & ((1 << at) - 1)
                    if not before >> (at - BREAK) or had_break(before) or closed(before, trips, at):
                        continue
                    # (only days with trips at all: a file may begin the day before yesterday)
                    usual = [daily[d] for d in range(max(0, at - BEFORE), at) if trips[d]]
                    if max((v for d, v in daily.items() if d >= at), default=0) < max(usual) * STOP_LEFT:
                        rows[at].append((lat, lon, max(1, round(sum(usual) / len(usual))), what,
                                         # (of those that ended, whether one could get off)
                                         int(off is None or any(k == what and not masks[s] >> at for k, s in
                                                                arrives.get(r["stop_id"].strip(), ())))))
                        break
        zone = "UTC"
        if "agency.txt" in names:
            zone = next((r["agency_timezone"].strip() for r in gtfs.read_rows(z, "agency.txt") if r.get("agency_timezone")), zone)
        found = []
        for at, trips in ends:
            day = begin + dt.timedelta(days=at)
            when = dt.datetime.combine(day, dt.time(NIGHT_H), ZoneInfo(zone))
            found.append({"day": day.isoformat(), "at": int(when.timestamp()), "stops": rows[at],
                          "before": max(trips[max(0, at - BEFORE):at]), "after": max(trips[at:], default=0)})
        return found


def cell(lat, lon):
    """The square of a hundredth of a degree a stop is in (apps/transit/src/ended.ts asks for these)."""
    return (math.floor(lat * 100) + 9000) * 36000 + math.floor(lon * 100) + 18000


def one(job):
    fid, path, first_day, days, *left_out = job
    try:
        return fid, ended(path, first_day, days, *left_out), None
    # (without it the apps say what they said before: no reason to stop an import)
    except (OSError, EOFError, KeyError, ValueError, IndexError, csv.Error, zipfile.BadZipFile, zlib.error) as e:
        return fid, [], repr(e)


def main(argv):
    feeds, out, first, days, *ids = argv
    left_out = {o: collections.defaultdict(list) for o in ("--drop-agency", "--only-agency", "--drop-line")}
    for line in sys.stdin:
        fid, _, rest = line.rstrip("\n").partition("|")
        option, _, value = rest.partition("|")
        if option in left_out:
            left_out[option][fid].append(value)
    paths = {fid: os.path.join(feeds, f"{fid}.gtfs.zip") for fid in ids}
    # (the big ones first, so that none of them is left for the end)
    jobs = sorted(((fid, p, dt.date.fromisoformat(first), int(days), *(names[fid] for names in left_out.values()))
                   for fid, p in paths.items() if os.path.exists(p)), key=lambda j: -os.path.getsize(j[1]))
    part = out + ".part"
    if os.path.exists(part):
        os.remove(part)
    db = sqlite3.connect(part)
    db.executescript("""CREATE TABLE ends (id INTEGER PRIMARY KEY, feed TEXT, day TEXT, at INTEGER);
        CREATE TABLE stops (cell INTEGER, lat REAL, lon REAL, ended INTEGER, departures INTEGER, kinds INTEGER, arrivals INTEGER);""")
    total, feeds_ended = 0, set()
    with concurrent.futures.ProcessPoolExecutor() as pool:
        for fid, found, error in pool.map(one, jobs):
            if error:
                print(f"    {fid}: {error}", file=sys.stderr)
            for end in found:
                if not end["stops"]:
                    continue
                stops = len({(lat, lon) for lat, lon, *_ in end["stops"]})  # (one with trams and buses is there twice)
                total += stops
                feeds_ended.add(fid)
                at = db.execute("INSERT INTO ends (feed, day, at) VALUES (?,?,?)", (fid, end["day"], end["at"])).lastrowid
                db.executemany("INSERT INTO stops VALUES (?,?,?,?,?,?,?)",
                               ((cell(lat, lon), lat, lon, at, *rest) for lat, lon, *rest in end["stops"]))
                print(f"    {fid} until {end['day']}: {end['before']} trips a day, then {end['after']}; {stops} stops")
    db.execute("CREATE INDEX by_cell ON stops (cell)")
    db.commit()
    db.close()
    os.replace(part, out)
    print(f"    {total} stops of {len(feeds_ended)} feeds have no timetable from some day on")


if __name__ == "__main__":
    main(sys.argv[1:])
