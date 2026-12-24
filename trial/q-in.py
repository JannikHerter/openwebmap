#!/usr/bin/env python3
"""q-in.py TRAINS.gtfs.zip OUT: questions within a new country, from its trains' file: from walking distance of a busy station to a place a few
km away (incity), to a station 50-150 km away (inmid) and over 300 km away (inlong). Busy stations come up more often."""
import collections, csv, io, math, random, sys, zipfile
z = zipfile.ZipFile(sys.argv[1]); random.seed(24); T = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig"))
S = {s["stop_id"]: s for s in T("stops.txt")}; n = collections.Counter()
for x in T("stop_times.txt"): n[S[x["stop_id"]].get("parent_station") or x["stop_id"]] += 1
P = [(float(S[i]["stop_lat"]), float(S[i]["stop_lon"])) for i in n]; W = list(n.values())
inside = [42.3 < a < 51.1 and -4.9 < b < 8.2 for a, b in P]; W = [w * i for w, i in zip(W, inside)]
km = lambda a, b: math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * math.cos(math.radians(a[0])))
near = lambda p, r: (lambda d, w: (p[0] + d * math.sin(w) / 111.2, p[1] + d * math.cos(w) / 111.2 / math.cos(math.radians(p[0]))))(r, random.random() * 6.2832)
out = []
for k in range(60):
    for s, lo, hi in ("incity", 2, 8), ("inmid", 50, 150), ("inlong", 300, 900):
        a = random.choices(P, W)[0]
        if s == "incity": b = near(a, random.uniform(lo, hi))
        else:
            while not lo < km(a, b := random.choices(P, W)[0]) < hi: a = random.choices(P, W)[0]
            b = near(b, random.uniform(0, .6))
        a = near(a, random.uniform(0, .6)); t = 1798326000 + random.randrange(9) * 86400 + random.randrange(6 * 3600, 21 * 3600)   # 27 December, 0:00 in Paris, and the days after
        out.append(f"{s} {a[0]:.5f} {a[1]:.5f} {b[0]:.5f} {b[1]:.5f} {t} {int(random.random() < .25)}")
open(sys.argv[2], "w").write("\n".join(out) + "\n")
