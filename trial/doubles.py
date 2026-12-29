"""doubles.py SCRIPT DIR SHELL [ID...]: trips that are still there twice on a day after the import's own merging: same operator, line, kind, stops, times
and boarding rules. In which columns do they differ, and is a whole line doubled or a single trip? SHELL: the output of transit-feeds.py shell."""
import collections, datetime as dt, glob, importlib.util, io, multiprocessing, os, shutil, sys, tempfile, time, contextlib
spec = importlib.util.spec_from_file_location("prepare", sys.argv[1]); P = importlib.util.module_from_spec(spec); spec.loader.exec_module(P)
FIRST, DAYS = dt.date.today(), 60
OPT, RT = collections.defaultdict(list), set()
for l in open(sys.argv[3]):
    kind, _, rest = l.rstrip("\n").partition(" "); f, *r = rest.split("|", 2)
    if kind == "prepare": OPT[f] += r
    if kind == "rt": RT.add(f)
COLS = ("route_id", "trip_headsign", "trip_short_name", "direction_id", "shape_id", "bikes_allowed", "wheelchair_accessible")
def one(path):
    name, tmp, t0 = os.path.basename(path)[:-9], tempfile.mkdtemp(dir=os.environ.get("RUNNER_TEMP")), time.time()
    try:
        d, out, log = f"{tmp}/x", [], io.StringIO()
        with contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
            if P.main([path, d, "--first-day", str(FIRST), "--days", str(DAYS), *OPT[name]]): return name, "not prepared: " + log.getvalue()[-200:], None
        z, names = P.Folder(d), set(os.listdir(d)); hi = FIRST + dt.timedelta(DAYS - 1)
        days = {k: sum(1 << (x - FIRST).days for x in v) for k, v in P.service_days(z, names, FIRST, hi).items()}; named = P.named_trips(z, names)
        ag = {a.get("agency_id", ""): a.get("agency_name", "") for a in P.read_rows(z, "agency.txt")} if "agency.txt" in names else {}; one_ag = next(iter(ag.values()), "") if len(ag) == 1 else ""
        ro = {r["route_id"]: (ag.get(r.get("agency_id", ""), one_ag), r.get("route_short_name") or r.get("route_long_name", ""), r.get("route_type", "")) for r in P.read_rows(z, "routes.txt")}
        trip = {}
        for r in P.read_rows(z, "trips.txt"):
            if b := days.get(r.get("service_id")): trip[r["trip_id"]] = (b, tuple(r.get(c, "") for c in COLS), P.trim(r.get("block_id") or ""), r.get("service_id"), r.get("vehicle_journey_code", ""))
        core, full, n, start = {}, {}, collections.Counter(), {}
        with z.open("stop_times.txt") as raw:
            head = P.header(raw.readline()); i = {c: k for k, c in enumerate(head)}; t, s, a, e = i["trip_id"], i["stop_id"], i["arrival_time"], i["departure_time"]; pu, do = i.get("pickup_type"), i.get("drop_off_type")
            for line in raw:
                c = line.rstrip(b"\r\n").split(b",") if b'"' not in line else [x.encode() for x in P.fields(line)]
                if len(c) <= max(t, s, a, e): continue
                x = P.trim(c[t].decode())
                if x not in trip: continue
                g = lambda k: (c[k].strip() or b"0") if k is not None and k < len(c) else b"0"
                if x not in core: start[x] = (c[s].decode(), c[e].decode())
                core[x] = hash((core.get(x), c[s], c[a].strip(), c[e].strip(), g(pu), g(do))); c.pop(t); full[x] = hash((full.get(x), tuple(c))); n[x] += 1
        groups = collections.defaultdict(list)
        for x in core: groups[(*ro.get(trip[x][1][0], ("?", "?", "?")), core[x])].append(x)
        loose = collections.defaultdict(int); twice = other = 0; why, ex = collections.Counter(), {}; line_all, line_two = collections.Counter(), collections.Counter(); gone = days2 = sure = 0
        for k, xs in groups.items():
            for x in xs: line_all[k[:3]] += trip[x][0].bit_count()
            if len(xs) < 2: continue
            kept = []
            for x in xs:
                y = next((y for y in kept if trip[y][0] & trip[x][0]), None)
                if y is None:
                    if kept: other += n[x]
                    kept.append(x); continue
                a, b = trip[y], trip[x]; diff = [c for c, u, v in zip(COLS, a[1], b[1]) if u != v]
                if full[x] != full[y]: diff.append("other columns of the calls")
                if bool(a[2]) != bool(b[2]) or a[2] != b[2]: diff.append("block")
                if x in named or y in named: diff.append("named by a row")
                rel = "same days" if a[0] == b[0] else "one within the other's days" if a[0] & b[0] in (a[0], b[0]) else "days overlap"
                why[rel, ", ".join(diff) or "nothing"] += n[x]; twice += n[x]; gone += 1; days2 += (a[0] & b[0]).bit_count(); ex.setdefault((rel, ", ".join(diff) or "nothing"), []).append((k[:3], start[x], y, a[1], a[2:], x, b[1], b[2:]))
            for x in xs:
                m = 0
                for y in xs:
                    if y != x: m |= trip[y][0] & trip[x][0]
                line_two[k[:3]] += m.bit_count()
        two_ops, by_ops = collections.defaultdict(list), collections.Counter()
        for k, xs in groups.items(): two_ops[k[1:]] += [(k[0], x) for x in xs]
        for xs in two_ops.values():
            seen = []
            for o, x in xs:
                if y := next((y for y in seen if y[0] != o and trip[y[1]][0] & trip[x][0]), None): by_ops[tuple(sorted((o, y[0])))] += n[x]
                seen.append((o, x))
        share = collections.Counter()
        for l, v in line_two.items():
            f = v / line_all[l]; share["over 90 %" if f > .9 else "50 to 90 %" if f > .5 else "10 to 50 %" if f > .1 else "under 10 %"] += v
        total = sum(n.values()); out.append(f"## {name}{' [live data]' if name in RT else ''}: {len(core)} trips, {total} calls; twice on a day: {gone} trips, {twice} calls ({100 * twice / max(1, total):.1f} %); same calls on other days: {other} calls; {time.time() - t0:.0f} s; {[l.strip() for l in log.getvalue().splitlines() if 'another one is the same' in l]}")
        if twice:
            out.append("   trip-days with a twin, by how much of their line has one: " + ", ".join(f"{k}: {v}" for k, v in share.most_common()))
            for k, v in why.most_common(8):
                out.append(f"   {v} calls: {k[0]}, differ in: {k[1]}"); q = ex[k]
                for w in (q[0], q[len(q) // 2]) if name.startswith("gb-") else q[:1]: out.append("        " + repr(w)[:700])
            out.append("   lines: " + "; ".join(f"{' '.join(l)} {v} of {line_all[l]}" for l, v in line_two.most_common(8)))
        if by_ops: out.append(f"   the same under two operators (not counted above): {sum(by_ops.values())} calls: " + "; ".join(f"{' / '.join(k)} {v}" for k, v in by_ops.most_common(5)))
        # between the files of one country: the same trip in two of them
        return name, "\n".join(out), ({(k, x, trip[x][0], n[x]) for k, xs in groups.items() for x in xs} if name.startswith("gb-") else None, total, twice, gone)
    except Exception as e: return name, "FAILED " + repr(e)[:300], None
    finally: shutil.rmtree(tmp, ignore_errors=True)
if __name__ == "__main__":
    fs = sorted(glob.glob(f"{sys.argv[2]}/*.gtfs.zip"), key=os.path.getsize, reverse=True); fs = [f for f in fs if len(sys.argv) < 5 or os.path.basename(f)[:-9] in sys.argv[4:]]
    where, T, C = collections.defaultdict(list), collections.Counter(), collections.defaultdict(collections.Counter)
    with multiprocessing.get_context("fork").Pool(4, maxtasksperchild=1) as pool:
        for name, text, r in pool.imap_unordered(one, fs):
            if r is None: print(name, text, flush=True); continue
            if r[2] or 'two operators' in text or name.startswith("gb-"): print(text, flush=True)
            for w in ("all", name.split("-")[0] + (" live" if name in RT else "")): C[w].update(calls=r[1], twice=r[2], trips=r[3])
            for k, x, b, n in r[0] or (): where[k].append((name, x, b, n))
    print("by country:"); [print("  ", c, dict(v), f"{100 * v['twice'] / max(1, v['calls']):.2f} %") for c, v in sorted(C.items(), key=lambda q: -q[1]["twice"]) if v["twice"]]
    pair = collections.Counter(); part = collections.Counter()
    for k, v in where.items():
        seen = []
        for name, x, b, n in v:
            y = next((y for y in seen if y[0] != name and y[2] & b), None); seen.append((name, x, b, n))
            if y: key = (*sorted((name, y[0])), "same trip id" if x == y[1] else "other trip id", "same days" if b == y[2] else "other days too"); pair[key] += n; part[key[2:]] += n
    print("between two files of Great Britain (calls):", dict(part)); [print("  ", v, *k) for k, v in pair.most_common(30)]
