"""rule.py SCRIPT join OUT DIR...   the unpacked files of one publisher as one: each stop, line and shape once, a trip with the same id, calls and days once
rule.py SCRIPT doubles DIR [all]     leaves trips out that run twice on a day. A trip whose bus drives on as another one (block_id) goes only with its
whole chain of that day, and only where another chain has all of it. `all`: every twin, whatever its chain, sign or day's neighbours are (an upper bound)."""
import collections, datetime as dt, importlib.util, itertools, os, sys, time
spec = importlib.util.spec_from_file_location("prepare", sys.argv[1]); P = importlib.util.module_from_spec(spec); spec.loader.exec_module(P)
FIRST, DAYS = dt.date.today(), 60; LO, HI = FIRST - dt.timedelta(P.MARGIN_DAYS), FIRST + dt.timedelta(DAYS + P.MARGIN_DAYS)
def bits_of(z, names): return {k: sum(1 << (x - LO).days for x in v) for k, v in P.service_days(z, names, LO, HI).items()}
def calls_of(z, known=None, ends=None):
    """trip → all its calls as a number. ends: also trip → [first departure, first stop, last stop, highest sequence]"""
    calls, n = {}, collections.Counter()
    with z.open("stop_times.txt") as raw:
        head = P.header(raw.readline()); col, dep, stop, seq = map(head.index, ("trip_id", "departure_time", "stop_id", "stop_sequence")); last = max(dep, stop, seq)
        for line in raw:
            t, rest = P.id_and_rest(line, col)
            if known is not None and t not in known: continue
            calls[t] = hash((calls.get(t), rest)); n[t] += 1
            if ends is not None:
                c = line.rstrip(b"\r\n").split(b",", last + 1) if b'"' not in line else [x.encode() for x in P.fields(line)]; at, was = int(c[seq]), ends.get(t)
                if was is None: ends[t] = [c[dep].strip().zfill(8), c[stop], c[stop], at]
                elif at > was[3]: was[2:] = c[stop], at
                else: was[0] = None   # (not in its order: left alone)
    return calls, n, head
def join(out, dirs):
    os.makedirs(out); files = {}; heads = {}; seen = collections.defaultdict(dict); trips = {}; said = collections.Counter()
    def row(name, r, head):
        if name not in files: files[name] = open(f"{out}/{name}", "w", newline="", encoding="utf-8"); heads[name] = head; files[name].write(",".join(head) + "\n"); row.w[name] = P.csv.writer(files[name], lineterminator="\n")
        row.w[name].writerow([r.get(c, "") for c in heads[name]])
    row.w = {}
    for i, d in enumerate(dirs):
        t0 = time.time(); z, names = P.Folder(d), set(os.listdir(d)); bits = bits_of(z, names); calls, n, head = calls_of(z)
        heads_in = {}
        for name in names:
            if name.endswith(".txt"):
                with z.open(name) as f: heads_in[name] = P.header(f.readline())
        for name, key in (("agency.txt", "agency_id"), ("stops.txt", "stop_id"), ("routes.txt", "route_id")):
            for r in P.read_rows(z, name):
                v = tuple(r.get(c, "") for c in (("stop_lat", "stop_lon") if name == "stops.txt" else ("agency_id", "route_short_name", "route_type") if name == "routes.txt" else ("agency_name",)))
                if (was := seen[name].setdefault(r[key], v)) is v: row(name, r, heads_in[name]); said[name + " kept"] += 1
                else: said[name + (" same" if was == v else " OTHER CONTENT")] += 1
        for name in ("calendar.txt", "calendar_dates.txt"):
            for r in P.read_rows(z, name) if name in names else (): r["service_id"] = f"{i}:{r['service_id']}"; row(name, r, heads_in[name])
        new = {}; shapes = set()
        for r in P.read_rows(z, "trips.txt"):
            t = r["trip_id"]; me = (calls.get(t), bits.get(r["service_id"], 0), r.get("route_id")); was = trips.get(t)
            if was == me: said["trips the same"] += 1; said["calls the same"] += n[t]; continue
            new[t] = t if was is None else f"{i}:{t}"; said["trips kept" if was is None else "trips with the id of another"] += 1
            if was is None: trips[t] = me
            r["trip_id"], r["service_id"] = new[t], f"{i}:{r['service_id']}"
            if (r.get("block_id") or "").startswith("same-trips-"): r["block_id"] = f"{i}:{r['block_id']}"
            shapes.add(r.get("shape_id")); row("trips.txt", r, heads_in["trips.txt"])
        if "frequencies.txt" in names:
            for r in P.read_rows(z, "frequencies.txt"):
                if r["trip_id"] in new: r["trip_id"] = new[r["trip_id"]]; row("frequencies.txt", r, heads_in["frequencies.txt"])
        todo = {s for s in shapes if s and s not in seen["shapes.txt"]}; seen["shapes.txt"].update(dict.fromkeys(todo))
        for name, ids, c in (("shapes.txt", todo, "shape_id"), ("stop_times.txt", new, "trip_id")):
            if name not in names: continue
            if name not in heads:
                heads[name] = heads_in[name]
                with open(f"{out}/{name}", "w") as f: f.write(",".join(heads[name]) + "\n")
            if heads[name] != heads_in[name]: raise SystemExit(f"{d}/{name}: other columns {heads_in[name]} than {heads[name]}")
            col = heads[name].index(c)
            with z.open(name) as src, open(f"{out}/{name}", "ab") as dst:
                src.readline()
                for line in src:
                    if col == 0 and not line.startswith(b'"'): x = P.trim(line.partition(b",")[0].decode())
                    else: x = P.trim(P.cell(line, col))
                    if x not in ids: continue
                    if name == "stop_times.txt" and ids[x] != x: r = P.fields(line); r[col] = ids[x]; line = P.csv_line(r, line)
                    dst.write(line if line.endswith(b"\n") else line + b"\n")
        print(f"{os.path.basename(d.rstrip('/'))}: {time.time() - t0:.0f} s", flush=True)
    for f in files.values(): f.close()
    with open(f"{dirs[0]}/feed_info.txt", "rb") as a, open(f"{out}/feed_info.txt", "wb") as b: b.write(a.read())
    print("joined:", dict(said))
def doubles(folder, everything):
    t0 = time.time(); z, names = P.Folder(folder), set(os.listdir(folder)); days = bits_of(z, names); named = P.named_trips(z, names)
    ag = {a.get("agency_id", ""): a.get("agency_name", "") for a in P.read_rows(z, "agency.txt")}
    line = {r["route_id"]: (r.get("agency_id", "") if not everything else ag.get(r.get("agency_id", "")), r.get("route_short_name") or r["route_id"], r.get("route_type")) for r in P.read_rows(z, "routes.txt")}
    on, look, sign, block, service_of = {}, {}, {}, collections.defaultdict(list), {}
    unseen = P.lines_without_numbers(z, names)
    for r in P.read_rows(z, "trips.txt"):
        t, b = r["trip_id"], P.trim(r.get("block_id") or "")
        if b: block[b].append(t)
        if not days.get(r["service_id"]) or t in named: continue
        on[t] = days[r["service_id"]]; service_of[t] = r["service_id"]; sign[t] = (r.get("trip_headsign", ""), bool(r.get("shape_id")))
        look[t] = (line[r["route_id"]], "" if r["route_id"] in unseen else r.get("trip_short_name", ""), *(r.get(c, "") for c in P.SAME_TRIP if c not in ("route_id", "shape_id", "trip_headsign", "trip_short_name")))
    ends = {}; calls, n, _ = calls_of(z, on, ends); print(f"read: {time.time() - t0:.0f} s, {len(on)} trips, {sum(n.values())} calls", flush=True)
    sig = {t: (hash(look[t]), calls[t]) for t in on if t in calls}
    # which lines are there twice, and which only have single trips that look alike?
    same = collections.defaultdict(list)
    for t, s in sig.items(): same[s].append(t)
    all_, two = collections.Counter(), collections.Counter()
    for ts in same.values():
        for t in ts:
            m = 0
            for u in ts:
                if u != t: m |= on[u]
            all_[look[t][0]] += on[t].bit_count(); two[look[t][0]] += (m & on[t]).bit_count()
    twice = {l for l in all_ if two[l] * 2 >= all_[l]}
    # the chains: what a bus drives one after the other on a day, as MOTIS joins it (nigiri: block::rule_services). [trips, days]
    chains, free = [], dict.fromkeys(sig); odd = 0
    for ts in block.values():
        if len(ts) < 2: continue
        if len(ts) > P.BLOCK_MAX_TRIPS or any(t not in sig or ends[t][0] is None for t in ts): odd += len(ts); [free.pop(t, None) for t in ts]; continue
        ts.sort(key=lambda t: ends[t][0]); parts = [((1 << (HI - LO).days + 1) - 1, ())]
        for t in ts:
            parts = [q for d, have in parts for q in ((d & on[t], (*have, t)), (d & ~on[t], have)) if q[0]]
            free.pop(t, None)
        for d, have in parts:
            rest = list(have)
            while rest:
                path = [rest.pop(0)]
                while (u := next((u for u in rest if ends[u][1] == ends[path[-1]][2] and ends[u][0] >= ends[path[-1]][0]), None)) is not None: rest.remove(u); path.append(u)
                chains.append([tuple(path), d])
    n_chains = len(chains); chains += [[(t,), on[t]] for t in free]
    print(f"{n_chains} chains of {sum(len(c[0]) for c in chains[:n_chains])} trips, {len(free)} trips of their own, {odd} left alone; {time.time() - t0:.0f} s", flush=True)
    order = {t: i for i, t in enumerate(sig)}; chains.sort(key=lambda c: (-len(c[0]), -sum(bool(sign[t][0]) for t in c[0]), order[c[0][0]]))
    where = collections.defaultdict(list); why = collections.Counter()
    for c in chains:
        path, d = c; first = sig[path[0]]
        for a, i in where[first]:
            if not d & a[1]: continue
            if [sig[t] for t in a[0][i:i + len(path)]] != [sig[t] for t in path]: continue
            if any(look[t][0] not in twice for t in path): why["a single double in its line: stays"] += sum(n[t] for t in path); break
            if any(sign[t][0] not in ("", sign[u][0]) or sign[t][1] and not sign[u][1] for t, u in zip(path, a[0][i:])): why["another sign: stays"] += sum(n[t] for t in path); continue
            d &= ~a[1]
            if not d: break
        c[1] = d
        if d:
            for i, t in enumerate(path): where[sig[t]].append((c, i))
    left = dict.fromkeys(on, 0)
    for path, d in chains:
        for t in path: left[t] |= d
    touched = {t for path, _ in chains for t in path}
    for t in on:
        if t not in touched: left[t] = on[t]
    if everything:
        core = collections.defaultdict(list)
        for t, s in sig.items(): core[look[t][0], calls[t]].append(t)
        for ts in core.values():
            m = 0
            for t in sorted(ts, key=order.get): left[t] = on[t] & ~m; m |= on[t]
    # what is still there twice, and what goes
    still = 0
    for ts in same.values():
        m = 0
        for t in ts: still += n[t] * bool(left[t] & m); m |= left[t]
    gone = {t for t in on if not left[t]}; fewer = {t for t in on if left[t] and left[t] != on[t]}
    # (no trip may be lost: on every day each look runs as before)
    for s, ts in (core if everything else same).items():
        a = b = 0
        for t in ts: a |= on[t]; b |= left[t]
        assert a == b, (s, ts)
    known, new, service = {}, {}, {}
    for k, v in days.items(): known.setdefault(v, k)
    for t in fewer:
        if left[t] not in known: known[left[t]] = f"once-{len(new)}"; new[known[left[t]]] = left[t]
        service[t] = known[left[t]]
    for name in ("trips.txt", "stop_times.txt"):
        with z.open(name) as src, open(f"{folder}/{name}.new", "wb") as dst:
            first = src.readline(); dst.write(first); head = P.header(first); col = head.index("trip_id")
            for l in src:
                t = P.trim(l.partition(b",")[0].decode() if col == 0 and not l.startswith(b'"') else P.cell(l, col))
                if t in gone: continue
                if name == "trips.txt" and t in service: r = P.fields(l); r[head.index("service_id")] = service[t]; l = P.csv_line(r, l)
                dst.write(l)
        os.replace(f"{folder}/{name}.new", f"{folder}/{name}")
    if "calendar_dates.txt" not in names:
        with open(f"{folder}/calendar_dates.txt", "w") as f: f.write("service_id,date,exception_type\n")
    with open(f"{folder}/calendar_dates.txt", "rb") as f: head = P.header(f.readline())
    with open(f"{folder}/calendar_dates.txt", "a") as f:
        for k, b in new.items():
            for i in range(b.bit_length()):
                if b >> i & 1: r = {"service_id": k, "date": f"{LO + dt.timedelta(i):%Y%m%d}", "exception_type": "1"}; f.write(",".join(r.get(c, "") for c in head) + "\n")
    total = sum(n.values()); print(f"{'every twin' if everything else 'the rule'}: {len(gone)} of {len(on)} trips gone, {sum(n[t] for t in gone)} of {total} calls ({100 * sum(n[t] for t in gone) / max(1, total):.1f} %), {len(fewer)} trips on fewer days; still twice: {still} calls; {dict(why)}; {len(twice)} of {len(all_)} lines are there twice; {time.time() - t0:.0f} s")
if sys.argv[2] == "join": join(sys.argv[3], sys.argv[4:])
else: doubles(sys.argv[3], sys.argv[4:] == ["all"])
