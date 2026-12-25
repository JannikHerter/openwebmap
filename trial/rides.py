"""rides.py A B: two unpacked copies of a feed. Every (day, all a passenger sees of the trip and its calls) of A must be in B and the other way round."""
import collections, csv, datetime as dt, hashlib, io, os, sys
W = "monday tuesday wednesday thursday friday saturday sunday".split(); LO, HI = dt.date(2026, 12, 18), dt.date(2027, 3, 2)
def rows(d, n):
    p = os.path.join(d, n)
    if not os.path.exists(p): return
    with open(p, encoding="utf-8-sig", newline="") as f:
        r = csv.reader(f); h = [c.strip() for c in next(r)]
        for x in r:
            if x: yield dict(zip(h, x))
def load(d):
    on = collections.defaultdict(set); D = lambda s: dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))
    for r in rows(d, "calendar.txt"):
        for i in range((HI - LO).days + 1):
            x = LO + dt.timedelta(i)
            if D(r["start_date"]) <= x <= D(r["end_date"]) and r[W[x.weekday()]].strip() == "1": on[r["service_id"]].add(i)
    for r in rows(d, "calendar_dates.txt"):
        i = (D(r["date"]) - LO).days
        if 0 <= i <= (HI - LO).days: (on[r["service_id"]].add if r["exception_type"].strip() == "1" else on[r["service_id"]].discard)(i)
    calls = collections.defaultdict(list)
    for r in rows(d, "stop_times.txt"):
        t = r.pop("trip_id"); s = r.pop("stop_sequence"); calls[t].append((int(s), hashlib.blake2b(repr(sorted(r.items())).encode(), digest_size=8).digest()))
    out = collections.Counter(); days = collections.Counter()
    for r in rows(d, "trips.txt"):
        t = r.pop("trip_id"); s = r.pop("service_id"); r.pop("vehicle_journey_code", 0); b = r.pop("block_id", "")
        c = b"".join(x for _, x in sorted(calls.get(t, [])))
        k = hashlib.blake2b(repr(sorted(r.items())).encode() + c, digest_size=12).digest()
        for i in on.get(s, ()): out[k, i] += 1
    return out
a, b = load(sys.argv[1]), load(sys.argv[2]); print(os.path.basename(sys.argv[1]), len(a), "rides,", len(a.keys() - b.keys()), "missing,", len(b.keys() - a.keys()), "new; several at once:", sum(v > 1 for v in a.values()), "->", sum(v > 1 for v in b.values()))
