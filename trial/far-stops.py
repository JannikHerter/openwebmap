"""far-stops.py DIR OUT.jsonl [PREFIX]: calls at stops that no vehicle can get to in time, in every trip of every file: a publisher's
wrong position. Every pair of consecutive stops is measured once; only trips with a far pair are looked at closely.
MIDDLE: out of reach from both neighbours, while these fit each other. END: a trip's first or last stop, out of reach from its one
neighbour (counted apart: which of the two is wrong can't be seen there)."""
import collections, csv, glob, io, json, math, multiprocessing, os, sys, time, zipfile
csv.field_size_limit(1 << 26)
FAR = 10          # km between two stops, below it nothing is looked at
SLACK = 120       # s: both times are rounded to the minute
def sec(t):
    try: h, m, s = t.split(":"); return int(h) * 3600 + int(m) * 60 + int(s)
    except ValueError: return None
def km(a, b):
    x = math.sin(math.radians(b[0] - a[0]) / 2) ** 2 + math.cos(math.radians(a[0])) * math.cos(math.radians(b[0])) * math.sin(math.radians(b[1] - a[1]) / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(x)))
def limit(kind):   # km/h, generous
    try: k = int(kind)
    except (TypeError, ValueError): k = 3
    return 1200 if 1100 <= k < 1200 else 450 if k == 2 or 100 <= k < 200 else 200 if k in (1, 4, 1000, 1200) or 400 <= k < 700 else 160
def rows(z, n):
    with z.open(n) as f:
        r = csv.reader(io.TextIOWrapper(f, "utf-8-sig", errors="replace")); h = [x.strip() for x in next(r)]
        for x in r:
            if x: yield dict(zip(h, x))
def scan(p):
    name, t0 = os.path.basename(p)[:-9], time.time()
    try:
        z = zipfile.ZipFile(p)
        if "stop_times.txt" not in z.namelist() or "stops.txt" not in z.namelist(): return name, None
        kind = {r["route_id"].strip(): (limit(r.get("route_type")), r.get("route_type"), r.get("route_short_name") or r.get("route_long_name", "")) for r in rows(z, "routes.txt")}
        route = {t["trip_id"].strip(): t["route_id"].strip() for t in rows(z, "trips.txt")}
        pos, label = {}, {}
        for s in rows(z, "stops.txt"):
            try: pos[s["stop_id"]] = (float(s["stop_lat"]), float(s["stop_lon"])); label[s["stop_id"]] = s.get("stop_name", "")
            except (ValueError, KeyError): pass
        dist, mid, end, fits, n = {}, {}, {}, collections.Counter(), collections.Counter()
        def note(d, s, km_, v, r, other, hits, flex):
            e = d.setdefault(s, dict(trips=0, km=0, kmh=0, lines=collections.Counter(), next=other, hits=0, flex=0))
            e["trips"] += 1; e["lines"][kind.get(r, (0, "", "?"))[2]] += 1; e["hits"] = max(e["hits"], hits); e["flex"] += flex
            if km_ > e["km"]: e.update(km=km_, kmh=v, next=other, type=kind.get(r, (0, "", ""))[1])
        def trip(t, v):
            n["trips"] += 1; n["calls"] += len(v)
            if any(v[i][0] > v[i + 1][0] for i in range(len(v) - 1)): v.sort(key=lambda x: x[0])
            v = [x for x in v if x[1] in pos]
            far = False
            for i in range(len(v) - 1):
                k = (v[i][1], v[i + 1][1])
                d = dist.get(k)
                if d is None: d = dist[k] = km(pos[k[0]], pos[k[1]])
                if d > FAR: far = True
            if not far: return
            n["far"] += 1
            r = route.get(t, ""); lim = kind.get(r, (160,))[0]
            a = [sec(x[2]) for x in v]; b = [sec(x[3]) for x in v]
            timed = [i for i in range(len(v)) if a[i] is not None and b[i] is not None]
            if len(timed) < 2: n["untimed"] += 1; return
            def leg(i, j):    # (km, km/h at least, out of reach): stops without a time have all the time between the timed ones around them
                x = max((k for k in timed if k <= i), default=None); y = min((k for k in timed if k >= j), default=None)
                d = km(pos[v[i][1]], pos[v[j][1]])
                if x is None or y is None: return d, 0, False
                kmh = d * 3600 / (max(0, a[y] - b[x]) + SLACK)
                return d, kmh, d > FAR and kmh > lim
            legs = [leg(i, i + 1) for i in range(len(v) - 1)]
            wrong = [i for i in range(1, len(v) - 1) if legs[i - 1][2] and legs[i][2] and not leg(i - 1, i + 1)[2]]
            out = sum(x[2] for x in legs)
            if out: n["trips_out"] += 1
            flex = any(x[4] not in ("", "0", "1") for x in v)
            for i in wrong: note(mid, v[i][1], min(legs[i - 1][0], legs[i][0]), min(legs[i - 1][1], legs[i][1]), r, label.get(v[i - 1][1]), out, flex)
            for i, l, o, after in ((0, 0, 1, 1), (len(v) - 1, len(legs) - 1, len(v) - 2, len(legs) - 2)):
                if len(legs) > 1 and legs[l][2] and not legs[after][2]: note(end, v[i][1], legs[l][0], legs[l][1], r, label.get(v[o][1]), out, flex)
            for i in range(len(v)):
                near = legs[max(0, i - 1):i + 1]
                if near and not any(x[2] for x in near): fits[v[i][1]] += 1
                elif out and i not in wrong and 0 < i < len(v) - 1 and all(x[2] for x in near): n["both_out_but"] += 1
        with z.open("stop_times.txt") as f:
            r = csv.reader(io.TextIOWrapper(f, "utf-8-sig", errors="replace")); h = [x.strip() for x in next(r)]
            T, A, D, S, Q = (h.index(x) for x in ("trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence")); P = h.index("pickup_type") if "pickup_type" in h else None
            last = max(T, A, D, S, Q); cur, v, done, again = None, [], set(), collections.defaultdict(list)
            for x in r:
                if len(x) <= last: continue
                t = x[T]
                if t != cur:
                    if cur is not None and cur not in again: trip(cur.strip(), v); done.add(cur)
                    cur, v = t, []
                    if t in done: again[t]
                c = (int(x[Q]), x[S], x[A], x[D], x[P].strip() if P is not None and len(x) > P else "")
                v.append(c)
                if t in again: again[t].append(c)
            if cur is not None and cur not in again: trip(cur.strip(), v)
        n["scattered"] = len(again)
        out = []
        for where, d in (("middle", mid), ("end", end)):
            for s, e in d.items():
                out.append(dict(feed=name, where=where, stop=s, name=label.get(s), at=pos[s], fits=fits[s], ends=end[s]["trips"] if where == "middle" and s in end else 0,
                                middles=mid[s]["trips"] if where == "end" and s in mid else 0, **{**e, "km": round(e["km"], 1), "kmh": round(e["kmh"]), "lines": e["lines"].most_common(4)}))
        out.sort(key=lambda e: (e["where"] == "end", -e["km"]))
        return name, dict(n, stops=len(pos), pairs=len(dist), s=round(time.time() - t0)), out
    except Exception as e: return name, repr(e)[:300], []
if __name__ == "__main__":
    fs = sorted(glob.glob(f"{sys.argv[1]}/{sys.argv[3] if len(sys.argv) > 3 else ''}*.gtfs.zip"), key=os.path.getsize, reverse=True); total = collections.Counter()
    with multiprocessing.Pool(int(os.environ.get("JOBS") or os.cpu_count())) as pool, open(sys.argv[2], "w") as o:
        for x in pool.imap_unordered(scan, fs):
            if len(x) == 2 or isinstance(x[1], str): print(x[0], "FAILED", x[1], flush=True); continue
            name, n, found = x
            for k, c in n.items(): total[k] += c
            for e in found: o.write(json.dumps(e, ensure_ascii=False) + "\n"); total[e["where"]] += 1; total[e["where"] + "_calls"] += e["trips"]
            if found or n.get("scattered") or n["s"] > 60:
                m = [e for e in found if e["where"] == "middle"]
                print(f"{name}: middle {len(m)} stops / {sum(e['trips'] for e in m)} calls, end {len(found) - len(m)} / {sum(e['trips'] for e in found if e['where'] == 'end')}; {n}", flush=True)
                for e in m[:15] + [e for e in found if e["where"] == "end"][:8]:
                    print(f"     {e['where']} {e['km']} km {e['kmh']} km/h {e['name']!r} {e['stop']} at {e['at'][0]:.4f},{e['at'][1]:.4f}; line {e['lines']} type {e.get('type')}, next to {e['next']!r}; {e['trips']} calls, fits in {e['fits']}, end {e['ends']} middle {e['middles']}, up to {e['hits']} legs out, on demand {e['flex']}")
    print(dict(total), len(fs), "files")
