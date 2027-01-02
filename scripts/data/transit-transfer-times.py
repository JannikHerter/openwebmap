#!/usr/bin/env python3
"""Writes a feed's transfers.txt with the times to change that our timetable uses, for publishers whose
licence asks for changes of their times ("Ajustement des temps de correspondance",
docs/data-sources/transit-timetable.md#the-times-to-change-we-use-as-files).

    transit-transfer-times.py FEED.gtfs.zip OUT.txt

Reads the publisher's file and applies the rule that MOTIS' import has with our patch
(scripts/data/transit-motis/README.md#a-publishers-time-to-change): between two stops, or at one, the time that
the file gives everybody, or the shorter one that it gives certain trips or lines there, rounded up to
whole minutes. Longer where one of the two stops needs more, or the straight line takes longer to walk.
Every other row and column stays as it is: rows without a time, "not possible", stay-seated ones.

Where the file gives certain trips or lines less, MOTIS' own way over other stops can take longer than that
minimum, and longer than here. None of the four French files has such rows (2026-12-26).
"""

import csv
import io
import math
import os
import sys
import zipfile

DEFAULT_MIN = 2  # a stop's own time to change where the file has none (nigiri: default_transfer_time)
WALK_M_PER_MIN = 90  # nigiri: kWalkSpeed, 1.5 m/s
EARTH_M = 6371000
NAMES = ("from_trip_id", "to_trip_id", "from_route_id", "to_route_id")


def rows(z, name):
    with z.open(name) as f:
        return list(csv.DictReader(io.TextIOWrapper(f, "utf-8-sig", newline="")))


def seconds(r):
    t = (r.get("min_transfer_time") or "").strip()
    return int(float(t)) if t else 0


def kind(r):
    return (r.get("transfer_type") or "0").strip() or "0"


def walk_min(a, b):
    """The whole minutes of the straight line between two points."""
    if a is None or b is None:
        return 0
    (lat1, lon1), (lat2, lon2) = ((math.radians(x) for x in p) for p in (a, b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return int(2 * EARTH_M * math.asin(math.sqrt(h)) / WALK_M_PER_MIN)


def times(transfers, stops):
    """{(from, to): minutes} for every change that the file gives everybody a time for."""
    parent = {s["stop_id"]: (s.get("parent_station") or "").strip() for s in stops}
    at = {s["stop_id"]: (float(s["stop_lat"]), float(s["stop_lon"])) for s in stops
          if (s.get("stop_lat") or "").strip() and (s.get("stop_lon") or "").strip()}
    given, less, own = {}, {}, {}
    for r in transfers:
        if kind(r) in ("3", "4", "5"):
            continue
        pair, s = (r["from_stop_id"], r["to_stop_id"]), seconds(r)
        up = -(-s // 60)
        if pair[0] == pair[1]:
            own[pair[0]] = min(s // 60, own.get(pair[0], s // 60))
        named = any((r.get(c) or "").strip() for c in NAMES)
        if not named and s > 0:
            given[pair] = min(up, given.get(pair, up))
        elif named or kind(r) == "1":
            less[pair] = min(up, less.get(pair, up))
    out = {}
    for (a, b), t in given.items():
        for p in (a, parent.get(a)):
            for q in (b, parent.get(b)):
                t = min(t, less.get((p, q), t))
        if a == b:
            out[a, b] = max(t, own[a])
        else:
            out[a, b] = max(t, own.get(a, DEFAULT_MIN), own.get(b, DEFAULT_MIN), walk_min(at.get(a), at.get(b)))
    return out


def adjusted(transfers, stops):
    """The rows with our times. A time for certain trips or lines only stays the publisher's."""
    ours = times(transfers, stops)
    for r in transfers:
        pair = (r["from_stop_id"], r["to_stop_id"])
        for_all = kind(r) not in ("3", "4", "5") and not any((r.get(c) or "").strip() for c in NAMES)
        yield {**r, "min_transfer_time": str(ours[pair] * 60)} if for_all and seconds(r) > 0 else r


def main(feed, out):
    with zipfile.ZipFile(feed) as z:
        transfers, stops = rows(z, "transfers.txt"), rows(z, "stops.txt")
    new = list(adjusted(transfers, stops))
    with open(out + ".part", "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, transfers[0].keys(), lineterminator="\n")
        w.writeheader()
        w.writerows(new)
    os.replace(out + ".part", out)
    longer = sum(seconds(b) > seconds(a) for a, b in zip(transfers, new))
    shorter = sum(seconds(b) < seconds(a) for a, b in zip(transfers, new))
    timed = sum(seconds(a) > 0 for a in transfers)
    print(f"{os.path.basename(out)}: {len(new)} rows, {timed} with a time, {longer} longer than the publisher's, {shorter} shorter")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(*sys.argv[1:])
