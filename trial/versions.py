"""versions.py SCRIPT DIR [DATE LINE...]: a line's older version ends when a newer one begins. An unpacked feed, before trips are merged (their days' first day tells the version).
On a day a line (operator, name, kind) may run by services that began on different days. When at least half of the newest one's trips also run in an older one, and it has
at least half as many as the biggest older one, it is the same line's next version, not an addition to it: the older ones don't run that day."""
import collections, datetime as dt, importlib.util, os, sys, time
spec = importlib.util.spec_from_file_location("prepare", sys.argv[1]); P = importlib.util.module_from_spec(spec); spec.loader.exec_module(P)
def old_versions(folder, lo, hi, say=None):
    z, names = P.Folder(folder), set(os.listdir(folder))
    if not {"trips.txt", "stop_times.txt", "routes.txt", "calendar.txt"} <= names: return None
    days = {k: sum(1 << (d - lo).days for d in v) for k, v in P.service_days(z, names, lo, hi).items()}
    start = {r["service_id"]: r["start_date"].strip() for r in P.read_rows(z, "calendar.txt")}; named = P.named_trips(z, names)
    line = {r["route_id"]: (r.get("agency_id", ""), P.trim(r.get("route_short_name") or ""), r.get("route_type", "")) for r in P.read_rows(z, "routes.txt")}
    runs = collections.defaultdict(lambda: collections.defaultdict(list))
    for r in P.read_rows(z, "trips.txt"):
        s, l = r["service_id"], line.get(r["route_id"], ("", "", ""))
        if days.get(s) and s in start and l[1] and r["trip_id"] not in named: runs[l][s].append(r["trip_id"])
    # only lines with services that began on different days, and share a day
    runs = {l: v for l, v in runs.items() if len({start[s] for s in v}) > 1}
    look = dict.fromkeys((t for v in runs.values() for ts in v.values() for t in ts), 0); n = collections.Counter()
    with z.open("stop_times.txt") as raw:
        head = P.header(raw.readline()); col = head.index("trip_id"); want = [head.index(c) for c in ("stop_id", "arrival_time", "departure_time")]; last = max(col, *want)
        for l in raw:
            c = l.rstrip(b"\r\n").split(b",") if b'"' not in l else [x.encode() for x in P.fields(l)]
            t = P.trim(c[col].decode()) if len(c) > last else None
            # (a sum: the rows of a trip needn't be in its order)
            if t in look: look[t] += hash(tuple(c[i] for i in want)); n[t] += 1
    less = collections.defaultdict(int); why = collections.Counter(); lines = set()
    for l, services in runs.items():
        parts = [((1 << (hi - lo).days + 1) - 1, ())]
        for s in services: parts = [q for d, have in parts for q in ((d & days[s], (*have, s)), (d & ~days[s], have)) if q[0]]
        for d, have in parts:
            begins = sorted({start[s] for s in have}, reverse=True)
            for i, b in enumerate(begins[:-1]):
                new = [look[t] for s in have if start[s] == b for t in services[s]]; old = [s for s in have if start[s] < b]
                before = {look[t] for s in old for t in services[s]}; twins = sum(x in before for x in new)
                if twins * 2 >= len(new) and len(new) * 2 >= max(len(services[s]) for s in old):
                    now = set(new); lines.add(l)
                    for s in old:
                        less[s, l] |= d
                        for t in services[s]: why["there in the newer version too" if look[t] in now else "only in the older version"] += n[t] * d.bit_count()
                    break
                why["calls of a newer service that adds to the line or changes most of it: all stay"] += sum(n[t] for s in have if start[s] == b for t in services[s]) * d.bit_count()
    # the trips' days
    known, new = {}, {}
    for k, v in days.items(): known.setdefault(v, k)
    service, gone = {}, set()
    for (s, l), d in less.items():
        left = days[s] & ~d
        if left == days[s]: continue
        if left and left not in known: known[left] = f"until-next-{len(new)}"; new[known[left]] = left
        for t in runs[l][s]:
            if left: service[t] = known[left]
            else: gone.add(t)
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
                if b >> i & 1: r = {"service_id": k, "date": f"{lo + dt.timedelta(i):%Y%m%d}", "exception_type": "1"}; f.write(",".join(r.get(c, "") for c in head) + "\n")
    return f"{len(lines)} lines have a newer version: {len(gone)} trips of older ones left out, {len(service)} end sooner; call-days {dict(why)}"
if __name__ == "__main__":
    first = dt.date.today(); t = time.time(); print(old_versions(sys.argv[2], first - dt.timedelta(P.MARGIN_DAYS), first + dt.timedelta(60 + P.MARGIN_DAYS)), f"{time.time() - t:.0f} s")
