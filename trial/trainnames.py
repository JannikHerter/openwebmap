import collections, csv, io, sys, zipfile
csv.field_size_limit(10**8)
for f in sys.argv[1:]:
    z = zipfile.ZipFile(f); N = {n.split("/")[-1]: n for n in z.namelist()}
    def rows(n):
        r = csv.reader(io.TextIOWrapper(z.open(N[n]), "utf-8-sig"), skipinitialspace=True); h = [x.strip() for x in next(r)]
        return h, ({k: x[i].strip() if i < len(x) else "" for i, k in enumerate(h)} for x in r)
    ah, A = rows("agency.txt"); A = {a.get("agency_id", ""): a["agency_name"] for a in A}
    rh, R = rows("routes.txt"); R = {r["route_id"]: r for r in R}; types = collections.Counter(r["route_type"] for r in R.values())
    print("\n#", f.split("/")[-1], dict(types), "\n routes:", rh)
    th, T = rows("trips.txt"); print(" trips:", th); g = collections.defaultdict(list); n = collections.Counter()
    for t in T:
        r = R.get(t["route_id"]);
        if not r or not (r["route_type"] == "2" or 100 <= int(r["route_type"]) < 200): continue
        k = (A.get(r.get("agency_id", ""), "")[:22], r["route_type"], r.get("route_short_name", "")[:26]); n[k] += 1
        if len(g[k]) < 4: g[k].append((r.get("route_long_name", "")[:34], t.get("trip_short_name", ""), t.get("trip_headsign", "")[:22]))
    for k, c in n.most_common(120): print("  ", *k, c, g[k][:3])
