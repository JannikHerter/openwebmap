#!/usr/bin/env python3
"""stops9.py TODAY NEW: today's stops that the new timetable doesn't have."""
import importlib.util, sys, re
src = open("trial/away.py").read().split("\nA, B = ")[0].replace("tp, np, country, N, *days = sys.argv[1:]", "tp, np = sys.argv[1:]")
exec(src)
names = {}
def tile2(port, a, b, c, d):
    r = get(port, "v6/map/stops", min=f"{a},{b}", max=f"{c},{d}", grouped="false")
    if r is not None and len(r) < 19000 or c - a < .002: return r or []
    m, n = (a + c) / 2, (b + d) / 2
    return [s for t in ((a, b, m, n), (a, n, m, d), (m, b, c, n), (m, n, c, d)) for s in tile2(port, *t)]
def allof(port): return {s["stopId"]: (s.get("name"), round(s["lat"], 4), round(s["lon"], 4)) for f in [P.submit(tile2, port, la, lo, la + 1, lo + 1) for la in range(41, 56) for lo in range(-6, 20)] for s in f.result()}
A, B = allof(tp), allof(np)
print("today", len(A), "new", len(B)); gone = sorted(set(A) - set(B)); print("gone", len(gone))
for k in gone[:60]: print(k, *A[k])
