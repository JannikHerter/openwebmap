"""gbdup.py DIR: Great Britain's regional files: trips that run in the next 14, 30, 60 days, and how many of them are copies
(the same calls at the same times on the same days, in the same file or in another region's)."""
import collections, csv, datetime as dt, glob, hashlib, io, os, sys, zipfile
from concurrent.futures import ProcessPoolExecutor
START = dt.date(2026, 12, 25); WD = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
P = lambda s: dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))
def one(path):
    z = zipfile.ZipFile(path); rd = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig"))
    days = collections.defaultdict(int)  # a bit per day from START - 7
    lo = START - dt.timedelta(7)
    for r in rd("calendar.txt"):
        a, b = max(P(r["start_date"]), lo), min(P(r["end_date"]), START + dt.timedelta(60))
        while a <= b:
            if r[WD[a.weekday()]] == "1": days[r["service_id"]] |= 1 << (a - lo).days
            a += dt.timedelta(1)
    for r in rd("calendar_dates.txt"):
        k = (P(r["date"]) - lo).days
        if 0 <= k <= 67: days[r["service_id"]] = days[r["service_id"]] | 1 << k if r["exception_type"] == "1" else days[r["service_id"]] & ~(1 << k)
    trips = {r["trip_id"]: days.get(r["service_id"], 0) for r in rd("trips.txt")}
    out, last, h, n, rows = [], None, None, 0, 0
    with z.open("stop_times.txt") as f:
        head = [c.strip() for c in f.readline().decode("utf-8-sig").split(",")]; t, a, d, s = (head.index(c) for c in ("trip_id", "arrival_time", "departure_time", "stop_id")); m = max(t, a, d, s) + 1
        def end():
            if last is not None and trips.get(last.decode()): out.append((h.digest(), trips[last.decode()], n))
        for line in io.BufferedReader(f, 1 << 22):
            c = line.split(b",", m); rows += 1
            if c[t] != last: end(); last, h, n = c[t], hashlib.blake2b(digest_size=8), 0
            h.update(c[s] + c[a] + c[d]); n += 1
        end()
    return os.path.basename(path)[:-9], len(trips), rows, out
if __name__ == "__main__":
    fs = sorted(glob.glob(sys.argv[1] + "/gb-*.zip"), key=lambda p: -os.path.getsize(p)); seen = {}; per = {}
    T = collections.Counter()
    with ProcessPoolExecutor(4) as x:
        for name, n, rows, out in x.map(one, fs):
            T["trips"] += n; T["rows"] += rows; own = set(); c = collections.Counter()
            for sig, bits, k in out:
                for w in (14, 30, 60):
                    if bits & ((1 << (w + 14)) - 1): T[f"trips {w} days"] += 1; T[f"rows {w} days"] += k
                T["60 days, trips there"] += 1
                if (sig, bits) in own: c["copy in the file"] += 1; T["copy in the file, rows"] += k
                elif (sig, bits) in seen: c["copy of another file"] += 1; T["copy of another file, rows"] += k
                elif sig in per: c["same calls, other days"] += 1; T["same calls, other days, rows"] += k
                own.add((sig, bits)); per.setdefault(sig, name)
            for o in own: seen.setdefault(o, name)
            print(name, n, "trips,", rows, "rows, running", len(out), dict(c), flush=True); T.update(c)
    print(dict(T))
