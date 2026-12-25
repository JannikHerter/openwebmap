"""cover.py FOLDER OLD NEW: what the questions of routing.full cover, and where the answers differ. Runs: tools/full.sh"""
import glob, re, sys, collections
d, a, b = sys.argv[1:4]; n = collections.Counter(); bad = collections.Counter(); ex = []; tot = js = 0
for f in sorted(glob.glob(f"out/{d}/{a}.*[0-9]")):
    s = f.rsplit(".", 1)[1]; x, y = (re.split(r"^Q ", open(f"out/{d}/{k}.{s}").read(), flags=re.M)[1:] for k in (a, b))
    if len(x) != len(y): print("DIFFERENT LENGTH", s, len(x), len(y))
    y = {q.split("\n")[0]: q for q in y}
    for q in x:
        l = [z for z in q.strip().split("\n") if not z.startswith("R")]; h = l[0]; tags = l[-1].split()[1:]; tot += 1; n.update(tags); js += sum(z[0] == "J" for z in l)
        m = y.get(h)
        if m is None: bad["missing"] += 1; continue
        m = [z for z in m.strip().split("\n") if not z.startswith("R")]
        if l[1:-1] != m[1:-1]:
            bad["ALL"] += 1; bad.update(tags); P, R = l[1:-1], m[1:-1]
            ex.append((s, h, [z[:200] for z in P if z not in R][:3], [z[:200] for z in R if z not in P][:3], " ".join(tags)))
print(f"{tot} searches, {js} journeys; DIFFERENT: {bad['ALL']}" + (f", missing {bad['missing']}" if bad["missing"] else ""))
if "-q" not in sys.argv: print("  ".join(f"{k} {v}" + (f" ({bad[k]} differ)" if bad[k] else "") for k, v in sorted(n.items(), key=lambda z: -z[1])))
for e in ex[:int(sys.argv[sys.argv.index("-n") + 1]) if "-n" in sys.argv else 3]: print("  seed", *e, sep=" | ")
