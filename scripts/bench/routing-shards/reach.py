#!/usr/bin/env python3
"""How far do edges and shortcuts reach out of their level 0 cell? Tells how wide a shard's
margin must be.   python3 -I reach.py <valhalla_tiles.tar>   (reads levels 0 and 1 only)"""
import collections, struct, sys, tarfile
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parent))
from valhalla_tiles import header
from tileset import COLS, SIZE, cell
U = np.uint64
T = {}
f = open(sys.argv[1], "rb")  # noqa
with tarfile.open(sys.argv[1]) as tar:
    for m in tar:
        n = m.name.lstrip("./")
        if n[:2] in ("0/", "1/") and n.endswith(".gph"):
            f.seek(m.offset_data); head = f.read(272); h = header(head)
            size = 32 * h["nodes"] + 8 * h["transitions"] + 48 * h["edges"]
            b = f.read(size)
            t = int(n[0]) | int("".join(n[2:-4].split("/"))) << 3
            nodes = np.frombuffer(b, "<u8", h["nodes"] * 4).reshape(-1, 4)
            e = np.frombuffer(b, "<u8", h["edges"] * 6, 32 * h["nodes"] + 8 * h["transitions"]).reshape(-1, 6)
            lv, tid = t & 7, t >> 3
            w = nodes[:, 0]
            lat = (tid // COLS[lv]) * SIZE[lv] - 90 + (w & U(0x3FFFFF)).astype(float) / 1e6
            lon = (tid % COLS[lv]) * SIZE[lv] - 180 + ((w >> U(26)) & U(0x3FFFFF)).astype(float) / 1e6
            cnt = ((nodes[:, 1] >> U(21)) & U(0x7F)).astype(int)
            T[t] = lat, lon, np.repeat(np.arange(len(nodes)), cnt), e.copy()
rows = []
for t, (lat, lon, start, e) in T.items():
    end = e[:, 0] & U((1 << 46) - 1); et = (end & U(0x1FFFFFF)).astype(int); ei = (end >> U(25)).astype(int)
    use = ((e[:, 2] >> U(40)) & U(63)).astype(int)
    length = ((e[:, 4] >> U(32)) & U(0xFFFFFF)).astype(int)
    c = cell(t); w = (c % COLS[0]) * 4 - 180; s = (c // COLS[0]) * 4 - 90
    for u in np.unique(et):
        if cell(int(u)) == c or u not in T: continue
        k = np.flatnonzero(et == u)
        la, lo = T[u][0][ei[k]], T[u][1][ei[k]]
        out = np.maximum.reduce([w - lo, lo - w - 4, s - la, la - s - 4])
        rows += zip(out.tolist(), length[k].tolist(), use[k].tolist(), la.tolist(), lo.tolist(), [t & 7] * len(k))
r = np.array(rows)
for name, sel in (("ferries (use 41)", r[:, 2] == 41), ("everything else", r[:, 2] != 41)):
    x = np.sort(r[sel][:, 0]); 
    print(name, len(x), "edges leave their cell; degrees beyond it: median %.3f, 99 %% %.3f, max %.3f" % (np.median(x), np.quantile(x, .99), x[-1]))
    q = r[sel]; print("  farthest:", [tuple(round(v, 3) for v in y) for y in q[np.argsort(-q[:, 0])][:4]])
