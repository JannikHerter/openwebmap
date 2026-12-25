"""idcheck.py DIR: every prepared feed: trips whose line, service or stops have no such id in the other files (MOTIS leaves them out without a word)."""
import csv, io, os, sys
from concurrent.futures import ProcessPoolExecutor
def col(p, *names):
    if not os.path.exists(p): return
    with open(p, "rb") as f:
        h = [c.strip(" \t\r\n") for c in next(csv.reader([f.readline().decode("utf-8-sig")]))]; ix = [h.index(n) for n in names]; m = max(ix)
        for l in f:
            r = l.rstrip(b"\r\n").split(b",") if b'"' not in l else None
            r = next(csv.reader([l.decode()]), []) if r is None else [x.decode() for x in r[: m + 1]]
            if len(r) > m: yield tuple(r[i] for i in ix)
def one(d):
    j = lambda n: os.path.join(d, n)
    try:
        R = {x for x, in col(j("routes.txt"), "route_id")}; V = {x for n in ("calendar.txt", "calendar_dates.txt") for x, in col(j(n), "service_id")}
        T = list(col(j("trips.txt"), "route_id", "service_id", "trip_id")); S = set(); last = None
        if len(T) < 1500000:
            for x, in col(j("stop_times.txt"), "trip_id"):
                if x != last: S.add(x); last = x
        return os.path.basename(d), len(T), sum(r not in R for r, _, _ in T), sum(v not in V for _, v, _ in T), sum(t not in S for _, _, t in T) if S else -1
    except Exception as e: return os.path.basename(d), repr(e), 0, 0, 0
if __name__ == "__main__":
    ds = [os.path.join(sys.argv[1], x) for x in sorted(os.listdir(sys.argv[1])) if os.path.isdir(os.path.join(sys.argv[1], x))]
    with ProcessPoolExecutor(3) as x: res = list(x.map(one, ds))
    print(len(res), "feeds; id, trips, without line, without service, without stops (-1: not counted)")
    for r in sorted(res, key=lambda r: -(r[2] + r[3] + max(r[4], 0))):
        if isinstance(r[1], str) or r[2] or r[3] or r[4]: print(*r)
