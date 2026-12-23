#!/usr/bin/env python3
"""Unpacks a GTFS feed for the MOTIS import (scripts/data/import-transit.sh).

    transit-prepare-feed.py FEED.gtfs.zip OUT_DIR [--first-day YYYY-MM-DD --days N]
                            [--drop-agency NAME]…
                            [--filler-transfer SECONDS]

Writes the feed's files into OUT_DIR (through OUT_DIR.part, renamed when complete) and prints
what it changed. Six reasons (docs/data-sources/transit.md#import-memory):

1. **A folder, not a zip.** MOTIS (nigiri) unpacks each file of a zip into its heap, the
   whole stop_times.txt at once (4.5 GB for DELFI), next to the trips it is building from
   it. From a folder it maps the files instead: page cache the kernel can drop and re-read.
2. **Only trips that run in the imported days.** With --first-day/--days, trips whose
   service has no day from first day − 7 to first day + days + 7 are left out (with their
   stop_times and frequencies rows), except the trips a stay-seated transfer names. MOTIS
   reads every trip into memory and keeps its id in tt.bin even when it never runs in the
   window (DELFI: a quarter of its trips).
   Calendars, stops, routes and shapes stay complete, and so does transfers.txt but for 4.
3. **Long-distance trains coded as plain rail** (route_type 2): the Dutch feed has NS
   International's ICE, Eurostar, EuroCity, Nightjet and GoVolta, Luxembourg's has CFL's
   TGV. MOTIS takes route_type 2 as regional, so "local and regional transport only" kept
   them (an ICE between Köln and Düsseldorf from the Dutch copy of the train). Their
   routes.txt rows get the class (CLASS) instead.
4. **Stay-seated transfers that can't be unrolled.** nigiri joins the trips that stay-seated
   transfers (type 4) link into every possible chain. Where trips are listed twice and linked
   to both copies of the next one (overlapping calendars in the Swiss feed), the chains are
   exponentially many: the CI import with the Swiss feed took an hour at a 10 GB heap (a minute
   without it), and the Swiss feed alone stayed in "Stay Seated" for over 10 minutes (22 s and
   2 GB without type 4 rows). nigiri stops after 10,000 steps since motis-project/nigiri#433 (after MOTIS 2.11.4),
   each step a chain from a first trip, whole or begun, whose days overlap. Here the same
   chains are counted, without their days (so this may catch a few more groups than nigiri),
   and instead of cutting the walk short, the type 4 transfers of a group with more than
   SEATED_MAX_CHAINS chains, or a cycle, are all left out (Swiss feed of 2026-12-11: 12 of
   230,474 groups, 1,401 of 339,743 rows; their trips all have a block_id, which MOTIS joins
   too).
5. **Operators another feed has** (--drop-agency, `drop_agencies` in transit-feeds.jsonl): the
   trips on the routes of the agencies with that name are left out.
6. **A filler as the time to change** (--filler-transfer, for DELFI 180): three quarters of
   DELFI's rows from a stop to itself say 180 s, from the change between two buses at one pole
   to the one across a station. MOTIS takes that as the least time a change needs, so a bus
   that leaves 2 minutes after the other comes in was never offered, and the trip before it,
   an hour earlier, was. Between poles only buses call at, at most BUS_CHANGE_M apart, the
   filler becomes BUS_CHANGE_S. Rows with another time, or for certain lines or trips, stay.

Everything else is copied byte for byte. Exit status 1 when the feed can't be read: the
caller then imports the zip as it is, unless the zip has stay-seated transfers (from the zip
MOTIS would get the groups that can't be unrolled too: the import stops instead). A feed none
of whose trips would be kept (not started yet, ended, or read differently here than by MOTIS)
is unpacked whole.

The files are read as MOTIS reads them (nigiri's GTFS loader at the commit MOTIS 2.11.4
pins): a row is a line (a quote never joins lines), header names are trimmed, ids are
compared as they stand, except a frequencies row's trip id, which MOTIS trims.

MOTIS decides whether to import a folder again from its files' names, sizes and times. So
every file gets the same time: the zip's, plus a few seconds that depend on this script and
the window. Unpacking the same download again with the same script and window gives the
same times, and MOTIS skips the import. A new download, script or window changes them.
"""

import csv
import datetime as dt
import errno
import io
import math
import os
import shutil
import sys
import zipfile
import zlib

# route_short_name (lower case) → GTFS route_type: 101 high-speed, 102 long-distance, 105 sleeper
CLASS = {
    "ice": "101", "eurostar": "101", "tgv": "101", "thalys": "101",
    "eurocity": "102", "eurocity direct": "102", "ec": "102", "ece": "102", "govolta": "102",
    "nightjet": "105", "nj": "105", "en": "105", "euronight": "105", "european sleeper": "105",
}
# days kept on either side of the window: MOTIS loads from the day before the first day, and a
# trip of an earlier service day can run into the window after midnight (times past 24:00)
MARGIN_DAYS = 7
# nigiri's limit (seated.cc kMaxSeatedCombinationSteps since nigiri#433)
SEATED_MAX_CHAINS = 10_000
# The least time to change between two buses, for poles this close. The planner of the state of
# Baden-Württemberg (EFA) takes 1 min at such stops; 2 min is also the least MOTIS takes for the
# walks it adds between stops itself. BUS_CHANGE_M: a minute's walk at the 1.2 m/s of our own
# walks (apps/transit), which leaves the other minute to spare.
BUS_CHANGE_S = 120
BUS_CHANGE_M = 72
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


def gtfs_date(s):
    s = s.strip()
    return dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))


def fields(line, encoding="utf-8"):
    """The fields of one line of a CSV. A row is a line: MOTIS reads every GTFS file line by
    line (utl::line_range splits at every line break, and a quote only groups text within its
    line), so a quote never joins lines here either. No file is read in another way."""
    return next(csv.reader([line.decode(encoding)]), [])


def trim(s):
    """Without the white space MOTIS skips around a header's names and a few values
    (utl::cstr::trim: blanks, tabs, line breaks)."""
    return s.strip(" \t\n")


def header(line):
    """A header line's column names, as MOTIS matches them: without a byte order mark, trimmed."""
    return [trim(h) for h in fields(line, "utf-8-sig")]


def read_rows(z, name):
    """A file of the zip row by row, as dicts by the header's names (a short row: without
    the missing ones)."""
    with z.open(name) as raw:
        src = io.BufferedReader(raw, 1 << 20)
        head = header(src.readline())
        for line in src:
            yield dict(zip(head, fields(line)))


def is_seated(transfer_type):
    """Whether a transfer_type is 4 (stay seated), read as the number MOTIS reads ("04" too)."""
    v = trim(transfer_type or "")
    return v.isascii() and v.isdigit() and int(v) == 4


def unrollable_seated(z):
    """The trips of the stay-seated groups (trips linked by type 4 transfers) with more than
    SEATED_MAX_CHAINS chains from a first trip (to any trip of the group), or with a cycle."""
    nxt, prev = {}, {}
    for r in read_rows(z, "transfers.txt"):
        a, b = r.get("from_trip_id"), r.get("to_trip_id")
        if is_seated(r.get("transfer_type", "")) and a and b:
            nxt.setdefault(a, set()).add(b)
            prev.setdefault(b, set()).add(a)
    seen, out = set(), set()
    for start in list(nxt):
        if start in seen:
            continue
        group, stack = [], [start]
        seen.add(start)
        while stack:
            t = stack.pop()
            group.append(t)
            for u in nxt.get(t, set()) | prev.get(t, set()):
                if u not in seen:
                    seen.add(u)
                    stack.append(u)
        # chains: in topological order (first trips first), a trip's count is the sum of the
        # previous ones'
        ins = {t: len(prev.get(t, ())) for t in group}
        order = [t for t in group if not ins[t]]
        for t in order:
            for u in nxt.get(t, ()):
                ins[u] -= 1
                if not ins[u]:
                    order.append(u)
        if len(order) < len(group):  # a cycle
            out.update(group)
            continue
        # the chains from a first trip and their beginnings, as nigiri's walk counts its steps:
        # in topological order, a trip ends as many as reach it
        ways, total = {}, 0
        for t in order:
            before = prev.get(t)
            ways[t] = min(SEATED_MAX_CHAINS + 1, sum(ways[u] for u in before)) if before else 1
            total += ways[t]
        if total > SEATED_MAX_CHAINS:
            out.update(group)
    return out


def links_across_blocks(z, drop, keep=None):
    """How many stay-seated transfers from a trip of `drop` MOTIS doesn't join another way:
    it joins the trips of one block_id itself, but not a block one of whose trips is in a
    stay-seated transfer that stays (nigiri then leaves the block to those transfers). Only
    rows whose two trips are imported (`keep`, None for all) count: MOTIS ignores the others."""
    left, stays = [], []  # (from, to) of the stay-seated transfers left out, and of those kept
    for r in read_rows(z, "transfers.txt"):
        a, b = r.get("from_trip_id"), r.get("to_trip_id")
        if is_seated(r.get("transfer_type", "")) and a and b and (
            keep is None or (a in keep and b in keep)
        ):
            (left if a in drop else stays).append((a, b))
    # the blocks of these trips only (not of the feed's 3 M trips: 0.4 GB more for one log line)
    named = {t for pair in left + stays for t in pair}
    block = {r.get("trip_id"): r.get("block_id", "") for r in read_rows(z, "trips.txt")
             if r.get("trip_id") in named}
    # (a row naming a trip trips.txt doesn't have: MOTIS ignores it)
    kept = {block[t] for pair in stays if pair[0] in block and pair[1] in block for t in pair
            if block[t]}
    n = 0
    for a, b in left:
        x = block.get(a)
        n += not x or x != block.get(b) or x in kept
    return n


def filter_seated(src, dst, drop):
    """Copies transfers.txt (binary files) without the stay-seated rows from a trip of
    `drop`, byte for byte. Returns how many it left out."""
    first = src.readline()
    dst.write(first)
    head = header(first)
    if "transfer_type" not in head or "from_trip_id" not in head:
        shutil.copyfileobj(src, dst, 1 << 20)
        return 0
    ty, a = head.index("transfer_type"), head.index("from_trip_id")
    left = 0
    for line in src:
        r = fields(line)
        if len(r) > max(ty, a) and is_seated(r[ty]) and r[a] in drop:
            left += 1
            continue
        dst.write(line)
    return left


def active_services(z, names, lo, hi):
    """service_ids with at least one day in [lo, hi] (calendar minus/plus calendar_dates)."""
    days = {}  # service_id → set of days in the window
    if "calendar.txt" in names:
        for r in read_rows(z, "calendar.txt"):
            if not r:
                continue
            start, end = max(gtfs_date(r["start_date"]), lo), min(gtfs_date(r["end_date"]), hi)
            on = [r.get(w, "0").strip() == "1" for w in WEEKDAYS]
            s = days.setdefault(r["service_id"], set())
            d = start
            while d <= end:
                if on[d.weekday()]:
                    s.add(d)
                d += dt.timedelta(days=1)
    if "calendar_dates.txt" in names:
        for r in read_rows(z, "calendar_dates.txt"):
            if not r:
                continue
            d = gtfs_date(r["date"])
            if lo <= d <= hi:
                s = days.setdefault(r["service_id"], set())
                if r["exception_type"].strip() == "1":
                    s.add(d)
                else:
                    s.discard(d)
    return {k for k, v in days.items() if v}


def routes_of(z, agencies):
    """The route_ids of the agencies with one of these names."""
    ids = {r.get("agency_id", "") for r in read_rows(z, "agency.txt") if trim(r.get("agency_name", "")) in agencies}
    return {r["route_id"] for r in read_rows(z, "routes.txt") if r.get("agency_id", "") in ids} if ids else set()


def is_bus(route_type):
    """Whether a GTFS route_type is a bus of any kind: the basic ones (3 bus, 11 trolleybus)
    and the extended ones (200s coach, 700s bus, 800s trolleybus)."""
    v = trim(route_type or "")
    return v in ("3", "11") or (len(v) == 3 and v.isascii() and v.isdigit() and v[0] in "278")


def trips_not_by_bus(z):
    """The ids of all trips by train, tram, ferry …"""
    buses = {r.get("route_id") for r in read_rows(z, "routes.txt") if is_bus(r.get("route_type"))}
    return {r["trip_id"] for r in read_rows(z, "trips.txt")
            if r.get("trip_id") and r.get("route_id") not in buses}


def cell(line, col):
    """One field of a line of a CSV, without parsing the rest of the line where that is safe."""
    cells = line.split(b",", col + 1)
    if len(cells) > col:
        v = cells[col]
        if len(v) > 1 and v[:1] == b'"' == v[-1:]:
            v = v[1:-1]
        if b'"' not in v and not any(b'"' in c for c in cells[:col]):
            return v.decode("utf-8")
    r = fields(line)
    return r[col] if len(r) > col else None


def shorten_fillers(path, z, filler, not_bus):
    """Rewrites transfers.txt: the rows with `filler` seconds between bus poles close together
    get BUS_CHANGE_S (see 5.), the others stay byte for byte. `not_bus`: the stops something
    else than a bus calls at. Returns how many rows it changed."""
    at = {}
    for r in read_rows(z, "stops.txt"):
        if r.get("stop_id") and r["stop_id"] not in not_bus:
            try:
                at[r["stop_id"]] = (float(r["stop_lat"]), float(r["stop_lon"]))
            except (KeyError, ValueError):
                pass  # no position: its rows stay
    changed = 0
    with open(path, "rb") as src, open(path + ".part", "wb") as dst:
        first = src.readline()
        dst.write(first)
        head = header(first)
        for line in src:
            r = dict(zip(head, fields(line)))
            a, b = at.get(r.get("from_stop_id")), at.get(r.get("to_stop_id"))
            named = any(r.get(f"{end}_{what}_id") for end in ("from", "to") for what in ("route", "trip"))
            if (a and b and not named and trim(r.get("transfer_type", "")) == "2"
                    and trim(r.get("min_transfer_time", "")) == str(filler)
                    and math.hypot(a[0] - b[0], (a[1] - b[1]) * math.cos(math.radians(a[0])))
                    * 111_320 <= BUS_CHANGE_M):
                r["min_transfer_time"] = str(BUS_CHANGE_S)
                out = io.StringIO(newline="")
                csv.writer(out, lineterminator="\r\n" if line.endswith(b"\r\n") else "\n").writerow(
                    [r.get(h, "") for h in head])
                line = out.getvalue().encode("utf-8")
                changed += 1
            dst.write(line)
    os.replace(path + ".part", path)
    return changed


def filter_rows(src, dst, keep_trip, stops_of=(), stops=None):
    """Copies a CSV (binary files) keeping the header and the rows whose trip_id keep_trip
    accepts, byte for byte. Adds the stops of the trips in `stops_of` to `stops`, of rows left
    out too. Returns (rows, kept)."""
    first = src.readline()
    dst.write(first)
    head = header(first)
    col = head.index("trip_id")
    stop_col = head.index("stop_id") if stops_of else -1
    rows = kept = 0
    for line in src:
        rows += 1
        if col == 0 and not line.startswith(b'"'):  # the usual layout: no CSV parsing
            tid = line.split(b",", 1)[0].decode("utf-8")
        else:
            r = fields(line)
            tid = r[col] if len(r) > col else None
        if tid in stops_of:
            stops.add(cell(line, stop_col))
        if tid is None or keep_trip(tid):
            dst.write(line)
            kept += 1
    return rows, kept


def classify_routes(src, dst):
    """routes.txt (binary files) with CLASS applied; returns the changed short names. Only a
    changed row is written anew, the others are copied byte for byte."""
    first = src.readline()
    dst.write(first)
    head = header(first)
    changed = []
    if "route_short_name" not in head:  # long names only: nothing to class
        shutil.copyfileobj(src, dst, 1 << 20)
        return changed
    rt, name = head.index("route_type"), head.index("route_short_name")
    for line in src:
        r = fields(line)
        cls = CLASS.get(r[name].strip().lower()) if len(r) == len(head) and r[rt] == "2" else None
        if cls:
            r[rt] = cls
            changed.append(r[name])
            out = io.StringIO(newline="")
            csv.writer(out, lineterminator="\r\n" if line.endswith(b"\r\n") else "\n").writerow(r)
            line = out.getvalue().encode("utf-8")
        dst.write(line)
    return changed


def prepare(feed, out, first_day=None, days=None, drop_agencies=(), filler=None):
    part = out + ".part"
    shutil.rmtree(part, ignore_errors=True)
    os.makedirs(part)
    with zipfile.ZipFile(feed) as z:
        names = {i.filename for i in z.infolist() if not i.is_dir()}
        unrollable = unrollable_seated(z) if "transfers.txt" in names else set()
        # the stops that aren't only for buses, from the trips and stop times
        shorten = filler is not None and {
            "routes.txt", "trips.txt", "stops.txt", "stop_times.txt", "transfers.txt"} <= names
        not_by_bus, not_bus = trips_not_by_bus(z) if shorten else set(), set()
        keep = None
        dropped = routes_of(z, drop_agencies) if drop_agencies else set()
        others = {r["trip_id"] for r in read_rows(z, "trips.txt")
                  if "trip_id" in r and r.get("route_id") not in dropped} if dropped else None
        if dropped:
            print(f"    {len(dropped)} routes of {', '.join(drop_agencies)} left out: another feed has them")
        if first_day is not None and "trips.txt" in names:
            lo = first_day - dt.timedelta(days=MARGIN_DAYS)
            hi = first_day + dt.timedelta(days=days + MARGIN_DAYS)
            services = active_services(z, names, lo, hi)
            # (the same rows as filter_rows sees, see fields)
            trips, keep = 0, set()
            for r in read_rows(z, "trips.txt"):
                trips += bool(r)
                if r.get("service_id") in services and "trip_id" in r:
                    keep.add(r["trip_id"])
            if trips and not keep:
                # a feed that hasn't started or has ended, or one this script reads
                # differently than MOTIS does: either way MOTIS gets every trip of it
                print(f"    none of the {trips} trips runs in the imported days: all kept")
                keep = None
            elif "transfers.txt" in names:
                # A stay-seated transfer (type 4) joins two trips by their ids, whenever
                # they run, and a block with one such trip is no longer joined by its
                # block_id (nigiri load_timetable.cc). Without one of the two trips MOTIS
                # would join the rest of the block in another way: both stay.
                seated = set()
                for r in read_rows(z, "transfers.txt"):
                    a, b = r.get("from_trip_id"), r.get("to_trip_id")
                    if is_seated(r.get("transfer_type", "")) and a and b and a not in unrollable:
                        seated |= {a, b}
                if seated - keep:
                    print(f"    {len(seated - keep)} trips outside the imported days kept:"
                          " stay-seated transfers name them")
                    keep |= seated
        if others is not None:
            keep = others if keep is None else keep & others
        for name in sorted(names):
            # (a feed's files are flat; anything in a subfolder isn't GTFS and MOTIS doesn't read it)
            if "/" in name or name.startswith("."):
                continue
            path = os.path.join(part, name)
            if name == "routes.txt":
                with z.open(name) as raw, open(path, "wb") as dst:
                    changed = classify_routes(io.BufferedReader(raw, 1 << 20), dst)
                if changed:
                    print(f"    {len(changed)} routes classed as long-distance: "
                          f"{', '.join(sorted(set(changed)))}")
            elif (keep is not None and name in ("trips.txt", "stop_times.txt", "frequencies.txt")
                  or not_by_bus and name == "stop_times.txt"):
                with z.open(name) as raw, open(path, "wb") as dst:
                    src = io.BufferedReader(raw, 1 << 20)
                    # (MOTIS trims the trip id of a frequencies row, of the others not)
                    trimmed = name == "frequencies.txt"
                    rows, kept = filter_rows(
                        src, dst,
                        lambda t: keep is None or (trim(t) if trimmed else t) in keep,
                        not_by_bus if name == "stop_times.txt" else (), not_bus)
                if keep is not None and (name != "frequencies.txt" or rows):
                    print(f"    {name}: {kept} of {rows} rows run in the imported days")
            elif name == "transfers.txt" and unrollable:
                with z.open(name) as raw, open(path, "wb") as dst:
                    left = filter_seated(io.BufferedReader(raw, 1 << 20), dst, unrollable)
                print(f"    {left} stay-seated transfers left out: their {len(unrollable)} trips"
                      f" chain in more than {SEATED_MAX_CHAINS:,} ways or in a circle (see 4.);"
                      f" {links_across_blocks(z, unrollable, keep)} of them are lost (the others link"
                      " trips of one block, which MOTIS joins itself)")
            else:
                with z.open(name) as src, open(path, "wb") as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
        if shorten:
            n = shorten_fillers(os.path.join(part, "transfers.txt"), z, filler, not_bus)
            print(f"    {n} changes between buses take {BUS_CHANGE_S} s instead of the filler {filler}")
    with open(__file__, "rb") as me:
        salt = zlib.crc32(me.read() + f"{first_day} {days} {drop_agencies} {filler}".encode()) % 100_000
    t = os.stat(feed).st_mtime_ns + salt * 1_000_000_000
    for name in os.listdir(part):
        os.utime(os.path.join(part, name), ns=(t, t))
    shutil.rmtree(out, ignore_errors=True)
    os.rename(part, out)


def main(argv):
    args, first_day, days, drop, filler = [], None, None, [], None
    it = iter(argv)
    for a in it:
        if a == "--first-day":
            first_day = dt.date.fromisoformat(next(it))
        elif a == "--days":
            days = int(next(it))
        elif a == "--drop-agency":
            drop.append(next(it))
        elif a == "--filler-transfer":
            filler = int(next(it))
        else:
            args.append(a)
    if len(args) != 2 or (first_day is None) != (days is None):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        prepare(args[0], args[1], first_day, days, drop, filler)
    except (OSError, zipfile.BadZipFile, KeyError, ValueError, StopIteration, csv.Error) as e:
        print(f"    could not prepare {args[0]}: {e!r}", file=sys.stderr)
        shutil.rmtree(args[1] + ".part", ignore_errors=True)
        # (a full disk is not the feed's fault: import-transit.sh stops)
        return errno.ENOSPC if getattr(e, "errno", None) == errno.ENOSPC else 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
