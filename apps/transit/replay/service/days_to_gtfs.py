"""Real days (the files of ../data) as a GTFS timetable: what was planned, for MOTIS (../README.md, "Does the finished service keep its word?").

    python3 days_to_gtfs.py <ch|de> <folder with GTFS stops and transfers|-> <new folder> <day files…>

A trip's id is <day>-<its number in the file>, which check.ts finds again. As in the replay (../src/world.rs): extra trips and stops
aren't in it, nor what was closed all day (but with FORESEEN=0: whoever looks at a day afterwards knows that, not the timetable), nor
trips nobody reported.
"""

import csv
import io
import math
import os
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

country, places, out, files = sys.argv[1], sys.argv[2], Path(sys.argv[3]), sys.argv[4:]
CLOSED = 4
FORESEEN = os.environ.get("FORESEEN") != "0"
LONG = set("ICE IC EC TGV RJ RJX NJ EN ICD ECE FLX IRE D ES WB TLK EIC THA EST NZ".split())
FAST = set("IR RE PE MEX FEX".split())


def route_type(product: str, kind: str) -> int:
    if product == "Zug":
        return 102 if kind in LONG else 103 if kind in FAST else 109 if kind in ("S", "SN") else 106
    # (the Swiss buses that are written "BUS" are of no kind in ../src/world.rs either: funicular)
    return {"Tram": 900, "Bus": 700, "Metro": 401, "Stadtbahn": 401}.get(product, 1400)


def station(text: str) -> str:
    if "sloid:" in text:
        digits = "".join(iter_digits(text.split("sloid:", 1)[1]))
        return str(8_500_000 + int(digits)) if digits and int(digits) < 100_000 else digits or text
    start = next((i for i, c in enumerate(text) if c.isdigit()), len(text))
    digits = "".join(iter_digits(text[start:]))
    return digits[:7] if len(digits) >= 7 else text


def iter_digits(text: str):
    for c in text:
        if not c.isdigit():
            return
        yield c


def lines(path: str):
    if not path.endswith(".zst"):
        yield from open(path, encoding="utf-8")
        return
    with subprocess.Popen(["zstd", "-dcq", path], stdout=subprocess.PIPE) as p:
        yield from io.TextIOWrapper(p.stdout, encoding="utf-8")


def table(name: str):
    path = Path(places) / f"{name}.txt.zst"
    rows = csv.reader(l.lstrip("\ufeff") for l in lines(str(path)))
    head = next(rows)
    return (dict(zip(head, r)) for r in rows)


def trips(path: str):
    """(number, head, calls) of each trip; a call: stop, arrival, departure, lateness known, no arrival, no departure, extra."""
    head, calls, n = None, [], -1
    for line in lines(path):
        f = line.rstrip("\n").split("\t")
        if f[0] == "T":
            if head:
                yield n, head, calls
            head, calls, n = f, [], n + 1
        elif f[0] == "S":
            names[station(f[1])] = f[2]
        elif "p" not in f[7] and (f[1] != "-" or f[4] != "-"):
            arr, dep = (int(x) if x != "-" else None for x in (f[1], f[4]))
            gone = "c" in f[7]
            known = f[2] not in ("", "-") or f[5] not in ("", "-")
            calls.append((station(f[0]), dep if arr is None else arr, arr if dep is None else dep, known, gone or "A" in f[7], gone or "D" in f[7], "a" in f[7]))
    if head:
        yield n, head, calls


def usable(head, calls) -> bool:
    if "x" in head[7] or len(calls) < 2:
        return False
    times = [t for c in calls for t in c[1:3]]
    if any(b < a for a, b in zip(times, times[1:])):
        return False
    return all(c[4] and c[5] for c in calls) or any(c[3] for c in calls)


names: dict[str, str] = {}
stops: set[str] = set()
out.mkdir(parents=True, exist_ok=True)
files_out = {n: open(out / f"{n}.txt", "w", encoding="utf-8", newline="") for n in ("agency", "stops", "routes", "trips", "stop_times", "calendar_dates", "transfers")}
write = {n: csv.writer(f, lineterminator="\n") for n, f in files_out.items()}
write["agency"].writerow(["agency_id", "agency_name", "agency_url", "agency_timezone"])
write["agency"].writerow(["a", "a", "https://example.org", "Europe/Zurich" if country == "ch" else "Europe/Berlin"])
write["routes"].writerow(["route_id", "agency_id", "route_short_name", "route_long_name", "route_type"])
write["trips"].writerow(["route_id", "service_id", "trip_id"])
write["stop_times"].writerow(["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "pickup_type", "drop_off_type"])
write["calendar_dates"].writerow(["service_id", "date", "exception_type"])
routes: dict[tuple, str] = {}

for path in files:
    day = path.rsplit("/", 1)[-1].split(".")[0].replace("-", "")
    write["calendar_dates"].writerow([day, day, 1])
    # a line from one stop to the next: how often planned, how often not run, before and after midnight
    hops: dict[tuple, list[int]] = defaultdict(lambda: [0, 0])

    def hops_of(head, calls):
        for a, b in zip(calls, calls[1:]):
            yield (head[2], head[4], head[5], a[0], b[0], a[2] >= 1440), a[5] or b[4]

    for _, head, calls in trips(path):
        if usable(head, calls):
            for hop, gone in hops_of(head, calls):
                hops[hop][0] += 1
                hops[hop][1] += gone
    kept = closed = 0
    for n, head, calls in trips(path):
        if not usable(head, calls):
            continue
        missing = [hop for hop, gone in hops_of(head, calls) if gone]
        if FORESEEN and missing and all(hops[h][0] == hops[h][1] >= CLOSED for h in missing):
            # everybody knows it in the morning
            calls = [c for c in calls if not (c[4] and c[5])]
            closed += 1
        else:
            calls = [(*c[:4], False, False, c[6]) for c in calls]
        calls = [c for c in calls if not c[6]]
        if len(calls) < 2:
            continue
        kept += 1
        line = (head[2], head[3], head[4], head[5])
        if line not in routes:
            routes[line] = f"r{len(routes)}"
            write["routes"].writerow([routes[line], "a", head[5] or head[4], "", route_type(head[3], head[4])])
        trip = f"{day}-{n}"
        write["trips"].writerow([routes[line], day, trip])
        for i, (stop, arr, dep, _, no_arr, no_dep, _) in enumerate(calls):
            stops.add(stop)
            write["stop_times"].writerow([trip, *(f"{t // 60:02}:{t % 60:02}:00" for t in (max(arr, 0), max(dep, 0))), stop, i, int(no_dep), int(no_arr)])
    print(day, kept, "trips,", closed, "of them closed in part or all day", file=sys.stderr)

at: dict[str, tuple[float, float]] = {}
change: dict[str, list[int]] = defaultdict(list)
if places != "-":
    for r in table("stops"):
        at.setdefault(station(r["stop_id"]), (float(r["stop_lat"]), float(r["stop_lon"])))
    for r in table("transfers"):
        a = station(r["from_stop_id"])
        if r["min_transfer_time"] and a == station(r["to_stop_id"]):
            change[a].append(int(r["min_transfer_time"]))
write["stops"].writerow(["stop_id", "stop_name", "stop_lat", "stop_lon"])
write["transfers"].writerow(["from_stop_id", "to_stop_id", "transfer_type", "min_transfer_time"])
minutes = lambda s: math.ceil(s / 60) * 60  # noqa: E731
order = sorted(stops)
for i, stop in enumerate(order):
    # (the German data has no places: anywhere in Germany, 3 km from the next one, does)
    lat, lon = at.get(stop) or ((50 + i // 100 * 0.026, 8.2 + i % 100 * 0.036) if country == "de" else (0.0, 0.0))
    write["stops"].writerow([stop, names.get(stop, stop), f"{lat:.6f}", f"{lon:.6f}"])
    usual = sorted(change[stop])[len(change[stop]) // 2] if change.get(stop) else (120 if country == "ch" else 240)
    write["transfers"].writerow([stop, stop, 2, minutes(min(900, max(60, usual)))])
if country == "de":
    # the parts of one station with numbers of their own share the name
    same = defaultdict(list)
    for stop in order:
        if names.get(stop):
            same[names[stop]].append(stop)
    for group in same.values():
        for a in group:
            for b in group:
                if a != b:
                    write["transfers"].writerow([a, b, 2, 360])
else:
    cell = lambda p: (math.floor(p[0] * 111_320 / 400), math.floor(p[1] * 75_000 / 400))  # noqa: E731
    grid = defaultdict(list)
    for stop in order:
        if stop in at:
            grid[cell(at[stop])].append(stop)
    for a in order:
        if a not in at:
            continue
        (x, y), (lat, lon) = cell(at[a]), at[a]
        for b in (b for i in (-1, 0, 1) for j in (-1, 0, 1) for b in grid.get((x + i, y + j), ())):
            q = at[b]
            d = math.hypot(math.radians(q[0] - lat), math.radians(q[1] - lon) * math.cos(math.radians((lat + q[0]) / 2))) * 6_371_000
            if a != b and d <= 400:
                write["transfers"].writerow([a, b, 2, minutes(int(d * 1.33 / 1.25) + 60)])
for f in files_out.values():
    f.close()
print(len(order), "stops,", len(routes), "lines", file=sys.stderr)
