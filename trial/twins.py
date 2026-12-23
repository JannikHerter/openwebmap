#!/usr/bin/env python3
"""twins.py FEEDS_DIR COUNTRY OUT.json DAY…: local lines (no trains) that a file of COUNTRY and a file of today's countries
both have. For each pair of lines: do they run at the same minutes (MOTIS mostly joins those) or not (both are shown)?"""
import collections, csv, datetime as dt, importlib.util, io, json, math, os, re, sys, zipfile
csv.field_size_limit(1 << 24)
here = os.path.dirname(os.path.abspath(sys.argv[0]))
spec = importlib.util.spec_from_file_location("prep", os.path.join(here, "../scripts/data/transit-prepare-feed.py")); prep = importlib.util.module_from_spec(spec); spec.loader.exec_module(prep)
root, country, out, *days = sys.argv[1:]
F = [json.loads(l) for l in open(os.path.join(here, "../scripts/data/transit-feeds.jsonl")) if l.strip()]
on = [f for f in F if not f.get("off") and not f.get("waits_for") and os.path.exists(f"{root}/{f['id']}.gtfs.zip")]
new = [f for f in on if f["country"] == country]; old = [f for f in on if f["country"] in ("de", "ch", "lu", "nl")]
CELL = 0.002  # 220 m north to south
cell = lambda la, lo: (int(la // CELL), int(lo // (CELL * 1.4)))
around = lambda c: [(c[0] + i, c[1] + j) for i in (-1, 0, 1) for j in (-1, 0, 1)]
def kind(t):
    t = int(t or 3)
    if t == 2 or 100 <= t < 118: return None
    return "tram" if t in (0, 5) or 900 <= t < 1000 else "metro" if t in (1, 12) or 400 <= t < 500 else "ship" if t == 4 or 1000 <= t < 1100 or t == 1200 else "cable" if t in (6, 7) or 1300 <= t < 1500 else "bus"
def rows(z, name):
    if name not in z.namelist(): return
    with z.open(name) as raw:
        r = csv.reader(io.TextIOWrapper(raw, "utf-8-sig", errors="replace")); head = [h.strip() for h in next(r)]
        yield head
        yield from r
def dicts(z, name):
    it = rows(z, name); head = next(it, None)
    for r in it or (): yield dict(zip(head, r))
def stops(z):
    o = {}
    for r in dicts(z, "stops.txt"):
        try: o[r["stop_id"]] = (float(r["stop_lat"]), float(r["stop_lon"]))
        except (ValueError, KeyError): pass
    return o
Z = {f["id"]: zipfile.ZipFile(f"{root}/{f['id']}.gtfs.zip") for f in new + old}
S = {k: stops(z) for k, z in Z.items()}
near = lambda ids: {n for i in ids for p in S[i].values() for n in around(cell(*p))}
A, B = near(f["id"] for f in new), near(f["id"] for f in old)
def mins(t): h, m, *_ = t.strip().split(":"); return int(h) * 60 + int(m)
def load(fid, other, day):
    """{line: {trip: [(cell point, minute)]}} of the trips that day with two stops near the other files' stops."""
    z = Z[fid]; names = set(z.namelist()); act = prep.active_services(z, names, day, day)
    ag = {r.get("agency_id", ""): r.get("agency_name", "").strip() for r in dicts(z, "agency.txt")}
    R = {}
    for r in dicts(z, "routes.txt"):
        if k := kind(r.get("route_type")): R[r["route_id"]] = (fid, ag.get(r.get("agency_id", ""), next(iter(ag.values()), "")), (r.get("route_short_name") or r.get("route_long_name") or "").strip(), k)
    T = {r["trip_id"]: R[r["route_id"]] for r in dicts(z, "trips.txt") if r.get("service_id") in act and r.get("route_id") in R}
    P = {s: p for s, p in S[fid].items() if cell(*p) in other}
    it = rows(z, "stop_times.txt"); head = next(it); t, s, d = head.index("trip_id"), head.index("stop_id"), head.index("departure_time"); w = max(t, s, d)
    trips = collections.defaultdict(list)
    for r in it:
        if len(r) > w and r[s] in P and r[t] in T and r[d].strip(): trips[r[t]].append((P[r[s]], mins(r[d])))
    L = collections.defaultdict(dict)
    for k, v in trips.items():
        if len(v) > 1: L[T[k]][k] = v
    return L
def dist(a, b): return math.hypot((a[0] - b[0]) * 111000, (a[1] - b[1]) * 111000 * math.cos(math.radians(a[0])))
plain = lambda n: re.sub(r"^[A-Za-z]*0*(?=\d)", "", n).lower()
res = []
for day in map(dt.date.fromisoformat, days):
    N, O = {}, {}
    for f in new:
        try: N.update(load(f["id"], B, day))
        except Exception as e: print("!", f["id"], repr(e)[:200])
    for f in old: O.update(load(f["id"], A, day)); print(day, f["id"], sum(k[0] == f["id"] for k in O), "lines near", flush=True)
    print(day, country, len(N), "lines near", flush=True)
    at = collections.defaultdict(list)  # cell, minute → (point, line, trip)
    where = collections.defaultdict(set)
    for l, tr in O.items():
        for t, v in tr.items():
            for p, m in v: at[cell(*p), m].append((p, l, t)); where[cell(*p)].add((p, l))
    for l, tr in sorted(N.items()):
        pts = {p for v in tr.values() for p, _ in v}; share = collections.Counter()
        for p in pts:
            for o in {o for c in around(cell(*p)) for q, o in where[c] if o[3] == l[3] and dist(p, q) < 150}: share[o] += 1
        cand = {o for o, n in share.items() if n >= 2 and n >= .4 * min(len(pts), len({p for v in O[o].values() for p, _ in v}))}
        if not cand: continue
        same = collections.Counter()
        for v in tr.values():
            hit = collections.Counter()
            for p, m in v:
                for t in {(o, t) for c in around(cell(*p)) for e in (m - 1, m, m + 1) for q, o, t in at.get((c, e), ()) if o in cand and dist(p, q) < 150}: hit[t] += 1
            best = {}
            for (o, t), n in hit.items(): best[o] = max(best.get(o, 0), n)
            for o, n in best.items():
                if n >= 3 or n >= .8 * len(v): same[o] += 1
        for o in cand:
            named = plain(o[2]) == plain(l[2])
            if named or same[o] >= .7 * min(len(tr), len(O[o])):
                res.append(dict(day=str(day), new=l, trips=len(tr), stops=len(pts), old=o, old_trips=len(O[o]), shared_stops=share[o], same_time=same[o], named=named))
json.dump(res, open(out, "w"), ensure_ascii=False)
print(f"\n{'day':10} new file, operator, line: trips | old file, operator, line: trips | stops shared | trips at the same minutes")
for r in sorted(res, key=lambda r: (r["day"], -(min(r["trips"], r["old_trips"]) - r["same_time"]))):
    print(r["day"], " / ".join(r["new"]), r["trips"], "|", " / ".join(r["old"]), r["old_trips"], "|", f"{r['shared_stops']}/{r['stops']}", "|", r["same_time"], "" if r["named"] else "(other name)")
