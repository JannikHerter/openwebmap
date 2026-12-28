"""far.py < questions: only those with both ends in Germany ("de") or Spain ("es"), far from Britain. The boxes leave out the edges."""
import sys
BOX = {"de": (48, 54, 7.5, 13.5), "es": (36, 43.5, -8, 2.5)}; n = {}
for l in sys.stdin:
    if not l.strip(): continue
    k, a, b, c, d, t, arr = l.split(); p = [float(x) for x in (a, b, c, d)]
    for x, (s, no, w, e) in BOX.items():
        if all(s <= p[i] <= no and w <= p[i + 1] <= e for i in (0, 2)) and n.get(x, 0) < 60: n[x] = n.get(x, 0) + 1; print(x, a, b, c, d, t, arr)
