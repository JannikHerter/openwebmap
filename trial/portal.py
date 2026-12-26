"""portal.py DUMP DIR: do the transfers.txt files for the French portal (DIR/files.json) say what the timetable has (DUMP, of dump_test.cc)?"""
import collections as C, csv, json, sys
have = C.defaultdict(dict)
for l in open(sys.argv[1]):
    r = l.rstrip("\n").split("\t")
    if r[0] == "P": have[r[1]][r[2], r[3]] = (int(r[7]), int(r[8]))
for f in json.load(open(sys.argv[2] + "/files.json")):
    fid = f["id"].removesuffix("-transfers"); c = C.Counter(); ex = []; T = {}
    for r in csv.DictReader(open(f"{sys.argv[2]}/{f['id']}.{f['sha256']}.txt", encoding="utf-8-sig", newline="")):
        if (r.get("transfer_type") or "0").strip() in ("3", "4", "5") or any(r.get(k) for k in ("from_trip_id", "to_trip_id", "from_route_id", "to_route_id")): continue
        t = (r.get("min_transfer_time") or "").strip()
        if t and int(t): k = r["from_stop_id"], r["to_stop_id"]; T[k] = min(T.get(k, 1e9), int(t))
    for k, t in T.items():
        assert t % 60 == 0
        for name, d in zip(("wheelchair", "walks"), have[fid].get(k, (-3, -3))):
            w = {-1: "not offered", -2: "stop not in the timetable", -3: "not in the list"}.get(d) or ("same" if d * 60 == t else "timetable longer" if d * 60 > t else "TIMETABLE SHORTER")
            c[name, "one stop" if k[0] == k[1] else "two stops", w] += 1
            if w.startswith(("TIME", "time")) and len(ex) < 8: ex.append((k, t // 60, d))
    print(f"{fid}: {len(T)} times, {f['bytes']} bytes"); [print("   ", *k, v) for k, v in sorted(c.items())]; print("   ", ex)
