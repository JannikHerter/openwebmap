#!/usr/bin/env python3
"""Complex restrictions of two tile sets as sets of records (time fields of records without a
time are uninitialised in 3.9.3 and left out):  rescmp.py <A> <B>"""
import collections, struct, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from tileset import *


def records(ts):
    out = collections.Counter()
    for t in ts.tiles:
        x = ts.get(t); o = x.h["offsets"]
        for d, p, stop in (("fwd", o["complex restrictions fwd"], o["complex restrictions rev"]), ("rev", o["complex restrictions rev"], o["edge info"])):
            while p < stop:
                w = struct.unpack_from("<QQQ", x.b, p); v = (w[2] >> 16) & 0x1F
                timed = (w[0] >> 46) & 1
                time = (w[0] >> 46, w[1] >> 46, w[2] >> 21) if timed else (w[2] >> 40 & 0x7F,)
                out[(t & 7, t, d, w[0] & M46, w[1] & M46, w[2] & 0xFFFF, struct.unpack_from(f"<{v}Q", x.b, p + 24), time)] += 1
                p += 24 + 8 * v
    return out


a, b = records(TileSet(sys.argv[1])), records(TileSet(sys.argv[2]))
d1, d2 = a - b, b - a
print(f"records A {sum(a.values())}, B {sum(b.values())}, same {sum((a & b).values())}, only A {sum(d1.values())}, only B {sum(d2.values())}")
print("  by level, only A:", dict(collections.Counter(k[0] for k in d1)), "only B:", dict(collections.Counter(k[0] for k in d2)))
# the same restriction by from and to, whatever its vias
ft = lambda c: {(k[1], k[2], k[3], k[4], k[5]) for k in c}
print(f"  ignoring the via edges: only A {len(ft(a) - ft(b))}, only B {len(ft(b) - ft(a))}")
