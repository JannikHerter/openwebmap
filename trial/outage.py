# outage.py PROBES FROM TO: the plans asked in that time: how many, which failed, how long no answer
import sys
a, b = float(sys.argv[2]), float(sys.argv[3])
rows = sorted((float(t), float(d), ok) for t, d, ok in (l.split() for l in open(sys.argv[1])) if a <= float(t) <= b)
bad = [r for r in rows if r[2] != "ok"]
kinds = {}
for r in bad: kinds[r[2]] = kinds.get(r[2], 0) + 1
spans, start = [], None
for t, d, ok in rows:
    if ok != "ok" and start is None: start = t
    if ok == "ok" and start is not None: spans.append(t - start); start = None
if start is not None: spans.append(b - start)
good = sorted(d for _, d, ok in rows if ok == "ok")
print(f"   plans asked {len(rows)}, failed {len(bad)} {kinds or ''}; NO ANSWER FOR {sum(spans):.1f} s"
      f" (longest {max(spans, default=0):.1f} s); slowest answer {good[-1] if good else 0:.1f} s")
