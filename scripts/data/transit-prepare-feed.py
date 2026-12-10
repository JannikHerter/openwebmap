#!/usr/bin/env python3
"""Unpacks a GTFS feed for the MOTIS import (scripts/data/import-transit.sh).

    transit-prepare-feed.py FEED.gtfs.zip OUT_DIR [--first-day YYYY-MM-DD --days N]

Writes the feed's files into OUT_DIR (through OUT_DIR.part, renamed when complete) and prints
what it changed. Three reasons (docs/data-sources/transit.md#import-memory):

1. **A folder, not a zip.** MOTIS (nigiri) unpacks each file of a zip into its heap, the
   whole stop_times.txt at once (4.5 GB for DELFI), next to the trips it is building from
   it. From a folder it maps the files instead: page cache the kernel can drop and re-read.
2. **Only trips that run in the imported days.** With --first-day/--days, trips whose
   service has no day from first day − 7 to first day + days + 7 are left out (with their
   stop_times and frequencies rows). MOTIS reads every trip into memory and keeps its id in
   tt.bin even when it never runs in the window (DELFI: a quarter of its trips).
   Calendars, stops, routes and shapes stay complete, and transfers.txt is copied as is.
3. **Long-distance trains coded as plain rail** (route_type 2): the Dutch feed has NS
   International's ICE, Eurostar, EuroCity, Nightjet and GoVolta, Luxembourg's has CFL's
   TGV. MOTIS takes route_type 2 as regional, so "local and regional transport only" kept
   them (an ICE between Köln and Düsseldorf from the Dutch copy of the train). Their
   routes.txt rows get the class (CLASS) instead.

Everything else is copied byte for byte. Exit status 1 when the feed can't be read.

MOTIS decides whether to import a folder again from its files' names, sizes and times. So
every file gets the same time: the zip's, plus a few seconds that depend on this script and
the window. Unpacking the same download again with the same script and window gives the
same times, and MOTIS skips the import. A new download, script or window changes them.
"""

import csv
import datetime as dt
import io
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
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


def text(z, name):
    return io.TextIOWrapper(z.open(name), "utf-8-sig", newline="")


def gtfs_date(s):
    s = s.strip()
    return dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))


def active_services(z, names, lo, hi):
    """service_ids with at least one day in [lo, hi] (calendar minus/plus calendar_dates)."""
    days = {}  # service_id → set of days in the window
    if "calendar.txt" in names:
        for r in csv.DictReader(text(z, "calendar.txt")):
            start, end = max(gtfs_date(r["start_date"]), lo), min(gtfs_date(r["end_date"]), hi)
            on = [r.get(w, "0").strip() == "1" for w in WEEKDAYS]
            s = days.setdefault(r["service_id"], set())
            d = start
            while d <= end:
                if on[d.weekday()]:
                    s.add(d)
                d += dt.timedelta(days=1)
    if "calendar_dates.txt" in names:
        for r in csv.DictReader(text(z, "calendar_dates.txt")):
            d = gtfs_date(r["date"])
            if lo <= d <= hi:
                s = days.setdefault(r["service_id"], set())
                if r["exception_type"].strip() == "1":
                    s.add(d)
                else:
                    s.discard(d)
    return {k for k, v in days.items() if v}


class RecordLines:
    """What csv.reader reads one record from: the line given, then on from the file for as
    long as csv asks for more (a quoted field is still open). `raw` collects its bytes."""

    def __init__(self, src):
        self.src, self.given, self.raw = src, None, []

    def __iter__(self):
        return self

    def __next__(self):
        if self.given is None:
            line = next(self.src)
        else:
            line, self.given = self.given, None
        self.raw.append(line)
        return line.decode("utf-8")


def records(src):
    """The records of a CSV (binary file): (bytes, fields). A line with an even number of
    quotes is its record (in a well-formed file no quoted field is open at its end), fields is
    None: not parsed. For an odd number csv says where the record ends: a quoted field's line
    breaks stay in it, and a stray quote inside an unquoted field is a character like any
    other (joining lines until the quotes were even made the rest of a file one record)."""
    lines = RecordLines(src)
    reader = csv.reader(lines)
    for line in src:
        if line.count(b'"') % 2 == 0:
            yield line, None
            continue
        lines.given, lines.raw = line, []
        fields = next(reader, [])
        yield (line if len(lines.raw) == 1 else b"".join(lines.raw)), fields


def filter_rows(src, dst, keep_trip):
    """Copies a CSV (binary files) keeping the header and the rows whose trip_id keep_trip
    accepts. Returns (rows, kept). Records are copied byte for byte (no re-quoting)."""
    header = src.readline()
    dst.write(header)
    col = next(csv.reader([header.decode("utf-8-sig")])).index("trip_id")
    rows = kept = 0
    for record, fields in records(src):
        rows += 1
        if fields is None and col == 0 and not record.startswith(b'"'):
            tid = record.split(b",", 1)[0].decode("utf-8")  # the usual layout: no CSV parsing
        else:
            if fields is None:
                fields = next(csv.reader([record.decode("utf-8")]), [])
            tid = fields[col] if len(fields) > col else None
        if tid is None or keep_trip(tid):
            dst.write(record)
            kept += 1
    return rows, kept


def classify_routes(src, dst):
    """routes.txt with CLASS applied; returns the changed short names."""
    rows = list(csv.reader(src))
    head = rows[0]
    changed = []
    if "route_short_name" not in head:  # long names only: nothing to class
        csv.writer(dst, lineterminator="\n").writerows(rows)
        return changed
    rt, name = head.index("route_type"), head.index("route_short_name")
    for r in rows[1:]:
        cls = CLASS.get(r[name].strip().lower()) if len(r) == len(head) and r[rt] == "2" else None
        if cls:
            r[rt] = cls
            changed.append(r[name])
    csv.writer(dst, lineterminator="\n").writerows(rows)
    return changed


def prepare(feed, out, first_day=None, days=None):
    part = out + ".part"
    shutil.rmtree(part, ignore_errors=True)
    os.makedirs(part)
    with zipfile.ZipFile(feed) as z:
        names = {i.filename for i in z.infolist() if not i.is_dir()}
        keep = None
        if first_day is not None and "trips.txt" in names:
            lo = first_day - dt.timedelta(days=MARGIN_DAYS)
            hi = first_day + dt.timedelta(days=days + MARGIN_DAYS)
            services = active_services(z, names, lo, hi)
            keep = set()
            for r in csv.DictReader(text(z, "trips.txt")):
                if r["service_id"] in services:
                    keep.add(r["trip_id"])
        for name in sorted(names):
            # (a feed's files are flat; anything in a subfolder isn't GTFS and MOTIS doesn't read it)
            if "/" in name or name.startswith("."):
                continue
            path = os.path.join(part, name)
            if name == "routes.txt":
                with text(z, name) as src, open(path, "w", encoding="utf-8", newline="") as dst:
                    changed = classify_routes(src, dst)
                if changed:
                    print(f"    {len(changed)} routes classed as long-distance: "
                          f"{', '.join(sorted(set(changed)))}")
            elif keep is not None and name in ("trips.txt", "stop_times.txt", "frequencies.txt"):
                with z.open(name) as raw, open(path, "wb") as dst:
                    src = io.BufferedReader(raw, 1 << 20)
                    rows, kept = filter_rows(src, dst, keep.__contains__)
                if name != "frequencies.txt" or rows:
                    print(f"    {name}: {kept} of {rows} rows run in the imported days")
            else:
                with z.open(name) as src, open(path, "wb") as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
    with open(__file__, "rb") as me:
        salt = zlib.crc32(me.read() + f"{first_day} {days}".encode()) % 100_000
    t = os.stat(feed).st_mtime_ns + salt * 1_000_000_000
    for name in os.listdir(part):
        os.utime(os.path.join(part, name), ns=(t, t))
    shutil.rmtree(out, ignore_errors=True)
    os.rename(part, out)


def main(argv):
    args, first_day, days = [], None, None
    it = iter(argv)
    for a in it:
        if a == "--first-day":
            first_day = dt.date.fromisoformat(next(it))
        elif a == "--days":
            days = int(next(it))
        else:
            args.append(a)
    if len(args) != 2 or (first_day is None) != (days is None):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        prepare(args[0], args[1], first_day, days)
    except (OSError, zipfile.BadZipFile, KeyError, ValueError, StopIteration, csv.Error) as e:
        print(f"    could not prepare {args[0]}: {e!r}", file=sys.stderr)
        shutil.rmtree(args[1] + ".part", ignore_errors=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
