"""rides-big.py A B: two unpacked copies of one big feed. Per day the set of rides (all a passenger sees of the trip and its calls) must be the same."""
import collections, csv, datetime as dt, os, sys, time
W = "monday tuesday wednesday thursday friday saturday sunday".split(); LO, HI = dt.date(2026, 12, 18), dt.date(2027, 3, 2)
def rows(d, n):
    p = os.path.join(d, n)
    if not os.path.exists(p): return
    with open(p, encoding="utf-8-sig", newline="") as f:
        r = csv.reader(f); h = [c.strip() for c in next(r)]; yield h
        for x in r:
            if x: yield x
def dicts(d, n):
    r = rows(d, n); h = next(r, None)
    for x in r: yield dict(zip(h, x))
def load(d):
    on = collections.defaultdict(set); D = lambda s: dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))
    for r in dicts(d, "calendar.txt"):
        for i in range((HI - LO).days + 1):
            x = LO + dt.timedelta(i)
            if D(r["start_date"]) <= x <= D(r["end_date"]) and r[W[x.weekday()]].strip() == "1": on[r["service_id"]].add(i)
    for r in dicts(d, "calendar_dates.txt"):
        i = (D(r["date"]) - LO).days
        if 0 <= i <= (HI - LO).days: (on[r["service_id"]].add if r["exception_type"].strip() == "1" else on[r["service_id"]].discard)(i)
    r = rows(d, "stop_times.txt"); h = next(r); t, s = h.index("trip_id"), h.index("stop_sequence"); calls, n = {}, 0
    for x in r:
        k, q = x[t], int(x[s]); n += 1
        x[t] = x[s] = ""; calls[k] = calls.get(k, 0) + hash((q, tuple(x))) & 0xffffffffffffffff
    r = rows(d, "trips.txt"); h = next(r); t, s, b = h.index("trip_id"), h.index("service_id"), h.index("block_id") if "block_id" in h else -1
    days, m = collections.defaultdict(list), 0
    for x in r:
        k, v = x[t], x[s]; m += 1; x[t] = x[s] = ""
        if b >= 0: x[b] = ""
        days[v].append(hash((tuple(x), calls.get(k, 0))))
    return n, m, on, days
a, b = load(sys.argv[1]), load(sys.argv[2]); print("stop times", a[0], "->", b[0], "trips", a[1], "->", b[1], flush=True)
def day(x, i): return [k for s, ks in x[3].items() if i in x[2].get(s, ()) for k in ks]
lost = new = rides = twice = 0
for i in range((HI - LO).days + 1):
    p, q = day(a, i), day(b, i); P, Q = set(p), set(q); rides += len(P); lost += len(P - Q); new += len(Q - P); twice += len(p) - len(P)
    if i % 7 == 0: print(LO + dt.timedelta(i), len(p), "trips ->", len(q), flush=True)
print(rides, "rides,", lost, "missing,", new, "new;", twice, "in the file twice on a day")
