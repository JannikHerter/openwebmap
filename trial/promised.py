"""promised.py CONFIG FEEDS_DIR CHANGES GIVEN.json NOW_PORT GIVEN_PORT OUT: changes a publisher allows in less time for certain lines or
trips than for everybody (transfers.txt with trip or route ids, or type 1), which today's timetable offers and the new one hides.
 1. In the timetables: every such pair of trips on DAYS, at the places whose time gets longer (CHANGES, of dump_test.cc).
 2. In the trips of given.py: how many of those that come later or not at all had such a change.
 3. Asked: a sample of 1, from a few stops before the change to a few after it. Does today's list have it, the new one not?"""
import bisect, collections as C, concurrent.futures as cf, csv, datetime as dt, io, json, os, random, re, sys, urllib.parse, urllib.request, zipfile
from zoneinfo import ZoneInfo
csv.field_size_limit(1 << 28)
DAYS = [dt.date(2026, 12, 29), dt.date(2027, 1, 2)]; IDS = ("from_trip_id", "from_route_id", "to_trip_id", "to_route_id"); SAMPLE = 120
def files(d, fid):
    p = f"{d}/build/feeds/{fid}"
    if not os.path.isdir(p): p = f"{d}/feeds/{fid}.gtfs.zip"
    if os.path.isdir(p): return lambda n: open(os.path.join(p, n), encoding="utf-8-sig", newline="") if os.path.exists(os.path.join(p, n)) else None
    z = zipfile.ZipFile(p); return lambda n: io.TextIOWrapper(z.open(n), "utf-8-sig", newline="") if n in z.namelist() else None
def rows(rd, n):
    f = rd(n); return csv.DictReader(f) if f else ()
def mins(t):
    t = t.strip()
    if not t: return None
    h, m, *_ = t.split(":"); return int(h) * 60 + int(m)
def best(R, k, i, ri, j, rj):
    """The least seconds the rows of this pair of places give for these two trips."""
    t = [R[q] for a in ((i, ""), ("", ri), ("", ""), (i, ri)) for b in ((j, ""), ("", rj), ("", ""), (j, rj)) if (q := (k, *a, *b)) in R]
    return min(t) if t else None
def feed(a):
    fid, d, changed, asked = a; rd = files(d, fid)   # changed: (from, to) -> (minutes today, minutes new)
    parent = {r["stop_id"]: r.get("parent_station") or "" for r in rows(rd, "stops.txt")}; route = {}; block = {}; serv = {}
    up = C.defaultdict(list)
    for x, y in changed:
        for p in {x, parent.get(x) or x}:
            for q in {y, parent.get(y) or y}: up[p, q].append((x, y))
    R = {}; kinds = C.Counter(); seated = set()
    for r in rows(rd, "transfers.txt"):
        k = (r.get("transfer_type") or "0").strip()
        if k == "4": seated.add((r.get("from_trip_id"), r.get("to_trip_id")))
        if k in ("3", "4", "5") or not (named := any(r.get(c) for c in IDS)) and k != "1": continue
        s = (r.get("min_transfer_time") or "").strip(); s = int(float(s)) if s else 0
        if not named and s: continue   # (a time for everybody, whatever its type)
        for pair in up.get((r["from_stop_id"], r["to_stop_id"]), ()):
            if -(-s // 60) >= changed[pair][1]: continue
            q = (pair, *(r.get(c) or "" for c in IDS)); R[q] = min(s, R.get(q, s)); kinds["type " + k + (" named" if named else " for everybody"), "one stop" if pair[0] == pair[1] else "two stops"] += 1
    res = dict(fid=fid, changed=[sum(x == y for x, y in changed), sum(x != y for x, y in changed)], rows={" ".join(k): v for k, v in kinds.items()}, days=[], asked=[], sample=[])
    if not R: return res
    tz = ZoneInfo(next(iter(rows(rd, "agency.txt")))["agency_timezone"]); name = {r["route_id"]: (r.get("route_short_name") or r.get("route_long_name") or "", r.get("route_type")) for r in rows(rd, "routes.txt")}
    on = [set() for _ in DAYS]
    for r in rows(rd, "calendar.txt"):
        for n, day in enumerate(DAYS):
            if r["start_date"] <= f"{day:%Y%m%d}" <= r["end_date"] and r[f"{day:%A}".lower()] == "1": on[n].add(r["service_id"])
    for r in rows(rd, "calendar_dates.txt"):
        for n, day in enumerate(DAYS):
            if r["date"] == f"{day:%Y%m%d}": (on[n].add if r["exception_type"] == "1" else on[n].discard)(r["service_id"])
    for r in rows(rd, "trips.txt"): route[r["trip_id"]] = r["route_id"]; serv[r["trip_id"]] = r["service_id"]; block[r["trip_id"]] = r.get("block_id") or ""
    pairs = {q[0] for q in R}; at = {x for p in pairs for x in p}; arr, dep = C.defaultdict(list), C.defaultdict(list); any_on = set().union(*on)
    f = rd("stop_times.txt"); c = csv.reader(f); h = next(c); T, A, D, S, P, O, Q = (h.index(x) if x in h else None for x in ("trip_id", "arrival_time", "departure_time", "stop_id", "pickup_type", "drop_off_type", "stop_sequence"))
    for r in c:
        if r[S] not in at or serv.get(r[T]) not in any_on: continue
        x, y = mins(r[A]), mins(r[D])
        if x is not None and (O is None or r[O] != "1"): arr[r[S]].append((x, r[T]))
        if y is not None and (P is None or r[P] != "1"): dep[r[S]].append((y, r[T]))
    for l in dep.values(): l.sort()
    lost = []
    for n, day in enumerate(DAYS):
        k = C.Counter(); places = C.Counter(); lines = C.Counter()
        for x, y in pairs:
            now, new = changed[x, y]; kind = "one stop" if x == y else "two stops"; dd = dep.get(y, [])
            for t, i in arr.get(x, ()):
                if serv[i] not in on[n]: continue
                for u, j in dd[bisect.bisect_left(dd, (t + now, "")):bisect.bisect_left(dd, (t + new, ""))]:
                    if i == j or serv[j] not in on[n] or (i, j) in seated or block[i] and block[i] == block[j]: continue
                    k[kind, "hidden"] += 1; s = best(R, (x, y), i, route[i], j, route[j])
                    if s is None or s > (u - t) * 60: continue
                    if route[i] == route[j]: k[kind, "promised, but the same line"] += 1; continue
                    k[kind, "promised"] += 1; places[x, y] += 1; lines[f"{name[route[i]][0]} > {name[route[j]][0]}"] += 1; lost.append((n, kind, x, y, i, j, t, u, s, now, new))
        res["days"].append(dict(day=str(day), n={" ".join(q): v for q, v in k.items()}, places=len(places), top=[(f"{x} > {y}", v) for (x, y), v in places.most_common(5)], lines=lines.most_common(8)))
    # 2. (MOTIS' trip ids: day_time_file_trip)
    tid = lambda s: s.split("_", 3)[3] if s and s.count("_") >= 3 else ""
    for key, i in asked:
        for ch in i[5]:
            x, y = (str(z)[len(fid) + 1:] for z in ch[7:9]); a_, b_ = tid(ch[9]), tid(ch[10])
            if (x, y) not in changed or ch[2] >= changed[x, y][1] or a_ not in route or b_ not in route: continue
            s = best(R, (x, y), a_, route[a_], b_, route[b_])
            if s is not None and s <= ch[2] * 60: res["asked"].append((key, "gone" if i[2] is None else (i[2] - i[1]) // 60, ch[:7], s, changed[x, y]))
    # 3.
    random.seed(3); pick = []
    for kind in ("one stop", "two stops"):
        l = [x for x in lost if x[1] == kind]; random.shuffle(l); pick += l[:SAMPLE]
    want = {t for x in pick for t in x[4:6]}; st = C.defaultdict(list)
    if want:
        f = rd("stop_times.txt"); c = csv.reader(f); next(c)
        for r in c:
            if r[T] in want: st[r[T]].append((int(r[Q]), mins(r[A]), mins(r[D]), r[S]))
    for n, kind, x, y, i, j, t, u, s, now, new in pick:
        a_ = [z for z in sorted(st[i]) if z[1] is not None and z[2] is not None and z[2] < t][-6:]; b_ = [z for z in sorted(st[j]) if z[1] is not None and z[1] > u][:6]
        if not a_ or not b_: continue
        base = dt.datetime.combine(DAYS[n], dt.time(12), tz).timestamp() - 43200; U = lambda m: int(base + m * 60)
        res["sample"].append(dict(kind=kind, a=f"{fid}_{x}", b=f"{fid}_{y}", start=f"{fid}_{a_[0][3]}", end=f"{fid}_{b_[-1][3]}", t0=U(a_[0][2]), arr=U(t), dep=U(u), there=U(b_[-1][1]), lines=[name[route[i]], name[route[j]]], says=s, min_now=now, min_new=new))
    return res
ts = lambda s: int(dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())
def plan(port, q):
    x = dict(fromPlace=q["start"], toPlace=q["end"], time=dt.datetime.fromtimestamp(q["t0"], dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), arriveBy="false", numItineraries="5", searchWindow="3600", directModes="", detailedTransfers="false", joinInterlinedLegs="false", useRoutedTransfers="true")
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v6/plan?{urllib.parse.urlencode(x)}", timeout=60) as f: return json.load(f)["itineraries"]
    except OSError as e: return f"{e} {e.read()[:200] if hasattr(e, 'read') else ''}"
def uses(its, q):
    for i in its:
        r = [l for l in i["legs"] if l.get("tripId")]
        if any((x["to"].get("stopId"), y["from"].get("stopId"), ts(x["endTime"]) // 60, ts(y["startTime"]) // 60) == (q["a"], q["b"], q["arr"] // 60, q["dep"] // 60) for x, y in zip(r, r[1:])): return True
    return False
def ask(q, ports):
    x, y = (plan(p, q) for p in ports)
    if isinstance(x, str) or isinstance(y, str): return dict(q, error=[z for z in (x, y) if isinstance(z, str)])
    l = [ts(i["endTime"]) for i in y if ts(i["startTime"]) >= q["t0"]]; o = [ts(i["endTime"]) for i in x if uses([i], q)]
    return dict(q, today=uses(x, q), new=uses(y, q), later=(min(l) - min(o)) // 60 if l and o else None)
def main():
    cfg, d, chg, giv, pn, pg, out = sys.argv[1:]; ids = sorted(re.findall(r"^    ([a-z0-9-]+):\n      path:", open(cfg).read(), re.M)); changed = C.defaultdict(dict)
    for l in open(chg):
        r = l.rstrip("\n").split("\t")
        if r[0] == "X": raise SystemExit("NOT COMPARED " + l)
        if r[0] == "P" and (0 <= int(r[6]) < int(r[8]) or 0 <= int(r[5]) < int(r[7])):   # (with the walks between stops, or the wheelchair's)
            k = (6, 8) if 0 <= int(r[6]) < int(r[8]) else (5, 7); changed[r[1]][r[2], r[3]] = (int(r[k[0]]), int(r[k[1]]))
    trips = C.defaultdict(list)
    for key, _, _, _, l in json.load(open(giv)):
        for i in l:
            if i[2] is None or i[2] > i[1]:
                for f in {str(z).split("_", 1)[0] for c in i[5] for z in c[7:8]}: trips[f].append((key, i))
    print(sum(map(len, changed.values())), "given times that get longer, in", len(changed), "of", len(ids), "files\n"); R = []
    with cf.ProcessPoolExecutor(3) as ex: R = list(ex.map(feed, [(f, d, c, trips[f]) for f, c in sorted(changed.items())]))
    with cf.ThreadPoolExecutor(4) as ex:
        for r in R: r["sample"] = list(ex.map(lambda q: ask(q, (pn, pg)), r["sample"]))
    json.dump(R, open(out, "w"), ensure_ascii=False)
    for r in R:
        print(f"## {r['fid']}: longer at {r['changed'][0]} stops, between {r['changed'][1]} pairs of stops; shorter times there for certain lines or trips: {r['rows'] or 'none'}")
        for x in r["days"]: print(f"   {x['day']}: {x['n']}, at {x['places']} places, most: {x['top'][:3]}; lines: {x['lines'][:6]}")
        for k in ("one stop", "two stops"):
            s = [q for q in r["sample"] if q["kind"] == k]; ok = [q for q in s if "error" not in q]; u = [q for q in ok if q["today"]]; g = [q for q in u if not q["new"]]; m = sorted(q['later'] for q in g if q['later'] is not None)
            if s: print(f"   asked, {k}: {len(ok)} ({len(s) - len(ok)} errors {[q['error'] for q in s if 'error' in q][:1]}), today's list has it {len(u)}, the new one no longer {len(g)}, there later by {(m[len(m) // 2], m[-1]) if m else '-'} min (median, most); nothing in the list {sum(q['later'] is None for q in g)}")
            for q in g[:6]: print(f"      {q['a']} {dt.datetime.fromtimestamp(q['arr'], dt.timezone.utc):%d.%m. %H:%M} UTC {q['lines'][0][0]} > {q['lines'][1][0]}: {(q['dep'] - q['arr']) // 60} min, promised from {q['says']} s, today {q['min_now']} min, new {q['min_new']} min, later {q['later']}")
        if r["asked"]: print("   in the everyday questions:", len(r["asked"])); [print("     ", x) for x in r["asked"][:10]]
if __name__ == "__main__": main()
