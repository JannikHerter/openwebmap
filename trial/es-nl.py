#!/usr/bin/env python3
"""es-nl.py NL.zip EUROSTAR.zip: every Eurostar that calls in the Netherlands, by number and day: does the Dutch file have it, with the same times? Its boarding rules there."""
import collections, csv, datetime as dt, io, sys, zipfile
def rows(z, n):
    if n in z.namelist(): yield from csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig"))
def load(path, wanted):
    z = zipfile.ZipFile(path); ag = {a["agency_id"]: a["agency_name"] for a in rows(z, "agency.txt")}
    rt = {r["route_id"]: (ag.get(r.get("agency_id"), ""), r["route_short_name"], r["route_long_name"], r["route_type"]) for r in rows(z, "routes.txt")}
    tr = {t["trip_id"]: t for t in rows(z, "trips.txt") if wanted(rt[t["route_id"]])}
    sv = {t["service_id"] for t in tr.values()}; days = collections.defaultdict(set)
    for c in rows(z, "calendar.txt"):
        if c["service_id"] in sv:
            d, e = (dt.datetime.strptime(c[k], "%Y%m%d").date() for k in ("start_date", "end_date"))
            while d <= e:
                if c[("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")[d.weekday()]] == "1": days[c["service_id"]].add(d.strftime("%Y%m%d"))
                d += dt.timedelta(1)
    for c in rows(z, "calendar_dates.txt"):
        if c["service_id"] in sv: (days[c["service_id"]].add if c["exception_type"] == "1" else days[c["service_id"]].discard)(c["date"])
    st = {s["stop_id"]: s for s in rows(z, "stops.txt")}; T = collections.defaultdict(list)
    for x in rows(z, "stop_times.txt"):
        if x["trip_id"] in tr: T[x["trip_id"]].append(x)
    out = collections.defaultdict(list)
    for k, l in T.items():
        l.sort(key=lambda x: int(x["stop_sequence"]))
        s = tuple((st[x["stop_id"]]["stop_name"], x["arrival_time"][:5], x["departure_time"][:5], (x.get("pickup_type") or "0") + (x.get("drop_off_type") or "0")) for x in l)
        for d in days[tr[k]["service_id"]]: out[d, tr[k].get("trip_short_name", "").lstrip("0")].append((s, rt[tr[k]["route_id"]]))
    return out
NL = ("Amsterdam", "Schiphol", "Rotterdam")
nl = load(sys.argv[1], lambda r: "eurostar" in " ".join(r).lower())
es = {k: v for k, v in load(sys.argv[2], lambda r: True).items() if any(x[0].startswith(NL) for s, _ in v for x in s)}
print("Dutch: days", min(d for d, _ in nl), max(d for d, _ in nl), "trains", sum(map(len, nl.values())), collections.Counter(r for v in nl.values() for _, r in v).most_common(8))
print("Eurostar: days", min(d for d, _ in es), max(d for d, _ in es), "trains", sum(map(len, es.values())))
end = min(max(d for d, _ in nl), max(d for d, _ in es)); start = max(min(d for d, _ in nl), min(d for d, _ in es))
hm = lambda s: {n[:6]: (a, b) for n, a, b, _ in s if n.startswith(NL)}
allnl = collections.defaultdict(list)
for (d, n), v in nl.items():
    for s, _ in v: allnl[d].append((n, s))
c = collections.Counter(); ex = collections.defaultdict(list)
for (d, n), v in sorted(es.items()):
    if not start <= d <= end: c["other day"] += 1; continue
    for s, _ in v:
        if (d, n) in nl: t = nl[d, n][0][0]; k = "same number"
        else:
            m = [x for x in allnl[d] if hm(x[1]) == hm(s)]; t = m[0][1] if m else None; k = f"other number ({m[0][0]} for {n})"[:12] if m else "gone"
        if t: k += ", " + ("NL times same" if hm(t) == hm(s) else "NL times differ") + ", " + ("same number of stops" if len(t) == len(s) else f"stops {len(s)} here, {len(t)} Dutch")
        c[k] += 1; ex[k].append((d, n, s, t))
for (d, n), v in sorted(nl.items()):
    if start <= d <= end and (d, n) not in es: c["only Dutch"] += 1; ex["only Dutch"].append((d, n, v[0][0], None))
for k, n in c.most_common():
    print("\n##", n, k)
    ds = collections.Counter(x[0] for x in ex[k]); print("  days", len(ds), *sorted(ds)[:3], "…", *sorted(ds)[-2:])
    for d, m, s, t in ex[k][:: max(1, len(ex[k]) // 4)][:4]:
        for w, q in (("here ", s), ("dutch", t)):
            if q: print("  ", d, m, w, " | ".join(f"{a[:11]} {b}-{e} {r}" for a, b, e, r in q))
print("\n## rules in the Dutch file")
for p, n in collections.Counter(" | ".join(f"{a[:14]}[{r}]" for a, _, _, r in s) for v in nl.values() for s, _ in v).most_common(20): print(n, p)
