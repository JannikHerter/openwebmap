#!/usr/bin/env python3
"""q-sets.py OUT DIR_G1 FLIXBUS.zip: 60 questions within group 1's feeds (ing1, 2-60 km) and 60 between FlixBus stops (coach, 100-800 km)."""
import collections, csv, glob, io, math, random, sys, zipfile
random.seed(24); km = lambda a, b: math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * math.cos(math.radians(a[0])))
near = lambda p, r: (lambda d, w: (p[0] + d * math.sin(w) / 111.2, p[1] + d * math.cos(w) / 111.2 / math.cos(math.radians(p[0]))))(r, random.random() * 6.2832)
def stops(f):
    z = zipfile.ZipFile(f); T = lambda n: csv.reader(io.TextIOWrapper(z.open(n), "utf-8-sig"))
    r = T("stop_times.txt"); i = next(r).index("stop_id"); n = collections.Counter(x[i] for x in r if len(x) > i)
    r = T("stops.txt"); h = next(r); a, b, c = (h.index(k) for k in ("stop_id", "stop_lat", "stop_lon")); S = {}
    for x in r:
        if len(x) <= max(a, b, c): continue
        try: S[x[a]] = float(x[b]), float(x[c])
        except ValueError: pass
    k = [s for s in n if s in S]; return [S[s] for s in k], [n[s] for s in k]
out = []
def ask(name, f, lo, hi, box=None):
    P, W = f
    if box: W = [w * (box[0] < p[0] < box[1] and box[2] < p[1] < box[3]) for p, w in zip(P, W)]
    for _ in range(3000):
        a, b = random.choices(P, W, k=2)
        if lo < km(a, b) < hi: break
    else: return print("none", name)
    a, b = near(a, random.uniform(0, .6)), near(b, random.uniform(0, .6)); t = 1798326000 + random.randrange(9) * 86400 + random.randrange(6 * 3600, 21 * 3600)
    out.append(f"{name} {a[0]:.5f} {a[1]:.5f} {b[0]:.5f} {b[1]:.5f} {t} {int(random.random() < .25)}")
F = [stops(f) for f in sorted(glob.glob(sys.argv[2] + "/*.zip")) if not any(x in f for x in ("bg-", "/lt."))]; print(len(F), "feeds")
for i in range(60): ask("ing1", F[i % len(F)], 2, 60)
f = stops(sys.argv[3])
for i in range(60): ask("coach", f, 100, 800, (44, 55, -2, 17))
open(sys.argv[1], "w").write("\n".join(out) + "\n"); print(collections.Counter(l.split()[0] for l in out))
