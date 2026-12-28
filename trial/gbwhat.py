"""gbwhat.py DIR: what is in Great Britain's files, counts only: size, days, trips by kind of transport and operator."""
import collections, csv, glob, io, os, sys, zipfile
K = {"0": "tram", "1": "metro", "2": "rail", "3": "bus", "4": "ferry", "5": "cable tram", "6": "cable car", "7": "funicular", "200": "coach"}
csv.field_size_limit(1 << 26)
for p in sorted(glob.glob(sys.argv[1] + "/gb-*.gtfs.zip")):
    z = zipfile.ZipFile(p); names = z.namelist(); rd = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig")) if n in names else iter(())
    ag = {a.get("agency_id", ""): a["agency_name"] for a in rd("agency.txt")}
    ro = {x["route_id"]: (K.get(x["route_type"], x["route_type"]), ag.get(x.get("agency_id", ""), "?")) for x in rd("routes.txt")}
    tr = collections.Counter(ro.get(t["route_id"], ("?", "?")) for t in rd("trips.txt"))
    cal = [(c["start_date"], c["end_date"]) for c in rd("calendar.txt")]
    print(f"\n== {os.path.basename(p)[:-9]}: {os.path.getsize(p) / 1e6:.0f} MB zip, {sum(i.file_size for i in z.infolist()) / 1e9:.2f} GB text (stop_times {z.getinfo('stop_times.txt').file_size / 1e9:.2f}, shapes {z.getinfo('shapes.txt').file_size / 1e9 if 'shapes.txt' in names else 0:.2f}); {len(ag)} operators, {len(ro)} lines, {sum(tr.values())} trips; services end {min(e for _, e in cal)} to {max(e for _, e in cal)}")
    print("   files:", " ".join(names)); print("   info:", next(rd("feed_info.txt"), None))
    kinds = collections.Counter()
    for (k, _), n in tr.items(): kinds[k] += n
    print("   trips by kind:", dict(kinds.most_common()))
    print("   not buses:", "; ".join(f"{k} {a} {n}" for (k, a), n in tr.most_common() if k not in ("bus", "coach", "200")) or "none")
    print("   biggest:", "; ".join(f"{a} {n}" for (k, a), n in tr.most_common(12)))
    print("   coaches/others:", "; ".join(f"{a} {n}" for (k, a), n in tr.most_common() if any(w in a.lower() for w in ("flix", "megabus", "national express", "citylink", "ember", "traws", "ferr", "tram", "metro", "underground", "dlr", "subway"))))
