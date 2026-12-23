#!/usr/bin/env python3
"""Tiles of set B that exist in set A, compared byte for byte, differences named down to the
edge/node field.   python3 -I tilecmp.py <A dir> <B dir> [<lon,lat corner> <quadrant>]
With a quadrant (nw, ne, sw, se) only the tiles that shard owns."""
import collections, os, re, sys
from pathlib import Path
import numpy as np
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from tileset import *
from valhalla_tiles import where, masked


def fields(name):
    """{field: (word, bit, size)} from the header's bitfields"""
    out, bit, on = {}, 0, False
    for l in open(Path(os.environ.get("VALHALLA_SRC", HERE / "src/valhalla-3.9.3")) / f"valhalla/baldr/{name}.h"):
        if re.match(r"\s*uint64_t (endnode_ : 46|lat_offset_ : 22)", l):
            on = True
        m = re.match(r"\s*uint(32|64)_t (\w+)_ : (\d+)", l)
        if on and m:
            out[m[2]] = (bit // 64, bit % 64, int(m[3]))
            bit += int(m[3])
        if on and "StopOrLine stopimpact_;" in l:
            out["stopimpact"] = (bit // 64, bit % 64, 24)
            out["edge_to_right"] = (bit // 64, bit % 64 + 24, 8)
            bit += 32
        if on and l.startswith("};"):
            return out


def main():
    a, b = TileSet(sys.argv[1]), TileSet(sys.argv[2])
    keep = lambda t: True
    if len(sys.argv) > 4:
        lon, lat = (float(x) for x in sys.argv[3].split(","))
        keep = lambda t: ("n" if cell(t) // COLS[0] >= (lat + 90) // 4 else "s") + ("e" if cell(t) % COLS[0] >= (lon + 180) // 4 else "w") == sys.argv[4]
    ta, tb = {t for t in a.tiles if keep(t)}, {t for t in b.tiles if keep(t)}
    print(f"tiles A {len(ta)}, B {len(tb)}; only A {sorted((t & 7, t >> 3) for t in ta - tb)[:8]}, only B {sorted((t & 7, t >> 3) for t in tb - ta)[:8]}")
    E, N = fields("directededge"), fields("nodeinfo")
    same, sec, f = 0, collections.Counter(), collections.Counter()
    ex = {}
    for t in sorted(ta & tb):
        x, y = a.get(t), b.get(t)
        if masked(x.b[:]) == masked(y.b[:]):
            same += 1
            continue
        for w in where(x.b[:], y.b[:]):
            sec[re.sub(r"\(\d.*", "", w)] += 1
            ex.setdefault(re.sub(r"\(\d.*", "", w), f"{t & 7}/{t >> 3} {w}")
        for F, p, q, what in ((E, x.edges, y.edges, "edge"), (N, x.nodes, y.nodes, "node")):
            if p.shape == q.shape:
                for n, (word, bit, size) in F.items():
                    if word >= p.shape[1]:
                        continue
                    m = np.uint64(((1 << size) - 1) << bit)
                    d = np.flatnonzero((p[:, word] & m) != (q[:, word] & m))
                    if len(d):
                        f[f"{what} {n}"] += len(d)
                        ex.setdefault(f"{what} {n}", [(f"{t & 7}/{t >> 3}", int(i), int(p[i, word] & m) >> bit, int(q[i, word] & m) >> bit) for i in d[:3]])
    print(f"identical {same} of {len(ta & tb)}")
    for k, v in sec.most_common():
        print(f"  {v:5} tiles differ in {k}   e.g. {ex[k]}")
    for k, v in f.most_common():
        print(f"  {v:5} records differ in {k}   e.g. {ex[k]}")


main()
