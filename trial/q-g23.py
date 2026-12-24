"""q-g23.py FEEDS_DIR OUT: 60 questions within the countries of groups 2 and 3 (ing23, 2-60 km) and 60 far ones (far23, 80-600 km), every country as often. Reads the first 4 million rows of a feed's stop_times. (python3 -I)"""
import collections, csv, glob, io, itertools, math, os, random, sys, zipfile
random.seed(25); km = lambda a, b: math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * math.cos(math.radians(a[0])))
near = lambda p, r: (lambda w: (p[0] + r * math.sin(w) / 111.2, p[1] + r * math.cos(w) / 111.2 / math.cos(math.radians(p[0]))))(random.random() * 6.2832)
C = collections.defaultdict(list)
for f in sorted(glob.glob(sys.argv[1] + "/*.gtfs.zip")):
    i = os.path.basename(f)[:-9]; c = i.split("-")[0]
    if c not in "fi no se ie gb pt es it pl at".split(): continue
    z = zipfile.ZipFile(f); N = {os.path.basename(n): n for n in z.namelist()}; T = lambda n: csv.reader(io.TextIOWrapper(z.open(N[n]), "utf-8-sig", errors="replace"), skipinitialspace=True)
    r = T("stop_times.txt"); k = [x.strip() for x in next(r)].index("stop_id"); n = collections.Counter(x[k].strip() for x in itertools.islice(r, 4_000_000) if len(x) > k)
    r = T("stops.txt"); h = [x.strip() for x in next(r)]; a, b, d = (h.index(x) for x in ("stop_id", "stop_lat", "stop_lon")); P = []; W = []
    for x in r:
        try: p = float(x[b]), float(x[d])
        except (ValueError, IndexError): continue
        if n[x[a].strip()] and abs(p[0]) > 1: P.append(p); W.append(n[x[a].strip()])
    if P: C[c].append((P, W, os.path.getsize(f)))
out = []
def ask(name, c, lo, hi):
    for _ in range(4000):
        F = random.choices(C[c], [x[2] for x in C[c]])[0]; a, b = random.choices(F[0], F[1], k=2)
        if lo < km(a, b) < hi: break
    else: return
    a, b = near(a, random.uniform(0, .6)), near(b, random.uniform(0, .6)); t = 1798326000 + random.randrange(9) * 86400 + random.randrange(6 * 3600, 21 * 3600)
    out.append(f"{name} {a[0]:.5f} {a[1]:.5f} {b[0]:.5f} {b[1]:.5f} {t} {int(random.random() < .25)}")
for i in range(60): ask("ing23", list(C)[i % len(C)], 2, 60)
L = [c for c in C if c in "fi no se ie es gb at".split()]
for i in range(60): ask("far23", L[i % len(L)], 80, 600)
open(sys.argv[2], "w").write("\n".join(out) + "\n"); print(collections.Counter(l.split()[0] for l in out), {c: len(v) for c, v in C.items()})
