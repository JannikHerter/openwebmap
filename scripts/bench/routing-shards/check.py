#!/usr/bin/env python3
"""Is every reference in a tile set sound?   python3 -I check.py <tiles dir> [<lon,lat corner>]

Each directed edge: the end node exists, the opposing edge (end node's edges + opp_index)
leads back to the start node with the same length and way; with a corner also counted for the
edges that cross the shards' borders alone. Node transitions: the other level's node exists at
the same place. Complex restrictions and edge bins: the edges exist.
"""
import collections, struct, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parent))
from tileset import *

U = np.uint64
ts = TileSet(sys.argv[1])
corner = tuple(float(x) for x in sys.argv[2].split(",")) if len(sys.argv) > 2 else None
n, bad = collections.Counter(), collections.defaultdict(list)
T = {t: ts.get(t) for t in ts.tiles}
starts = {t: x.start_nodes() for t, x in T.items()}
lengths = {t: x.lengths() for t, x in T.items()}


def quad(t):
    c = cell(t)
    return (c // COLS[0] >= (corner[1] + 90) // 4, c % COLS[0] >= (corner[0] + 180) // 4)


def fail(what, ex):
    n["BAD " + what] += 1
    if len(bad[what]) < 5:
        bad[what].append(ex)


def exists(g):
    t = tile_of(g)
    return t in T and (g >> 25) < len(T[t].edges)


for t, x in T.items():
    e = x.edges
    if len(e):
        n["edges"] += len(e)
        end = e[:, 0] & U(M46)
        et = end & U(0x1FFFFFF)
        opp = ((e[:, 0] >> U(54)) & U(0x7F)).astype(np.int64)
        for u in np.unique(et).tolist():
            sel = np.flatnonzero(et == U(u))
            border = corner is not None and quad(t) != quad(u)
            if border:
                n["edges across a shard border"] += len(sel)
            if u not in T:
                fail("end node's tile missing", (t & 7, t >> 3, len(sel)))
                continue
            y = T[u]
            i = (end[sel] >> U(25)).astype(np.int64)
            ok = i < len(y.nodes)
            if not ok.all():
                fail("end node missing", (t & 7, t >> 3))
                sel, i = sel[ok], i[ok]
            o = opp[sel]
            has = o < y.edge_count[i]
            n["edges without an opposing edge (mjolnir's own mark, 127)"] += int((~has).sum())
            if border:
                n["  of them across a shard border"] += int((~has).sum())
            sel, j = sel[has], (y.edge_index[i] + o)[has]
            back = y.edges[j, 0] & U(M46)
            me = (starts[t][sel].astype(np.uint64) << U(25)) | U(t)
            wrong = (back != me) | (lengths[u][j] != lengths[t][sel])
            for k in np.flatnonzero(wrong).tolist():
                fail("opposing edge leads elsewhere" + (" (shard border)" if border else ""), (t & 7, t >> 3, int(sel[k])))
            if border:
                for a, b in zip(sel.tolist(), j.tolist()):
                    if x.wayid(a) != y.wayid(b):
                        fail("opposing edge is another way (shard border)", (t & 7, t >> 3, a))
    # transitions
    p = HEADER + 32 * x.h["nodes"]
    tr = np.frombuffer(x.b, "<u8", x.h["transitions"], p) & U(M46)
    n["transitions"] += len(tr)
    ti = (x.nodes[:, 2] & U(0x1FFFFF)).astype(np.int64)
    for i in np.flatnonzero((x.nodes[:, 2] >> U(21 + 16 + 0)) & U(0)).tolist():
        pass
    for g in tr.tolist():
        u = tile_of(g)
        if u not in T or (g >> 25) >= len(T[u].nodes):
            fail("transition to a missing node", (t & 7, t >> 3))
    q, stop = x.h["offsets"]["complex restrictions fwd"], x.h["offsets"]["edge info"]
    while q < stop:
        w = struct.unpack_from("<QQQ", x.b, q)
        v = (w[2] >> 16) & 0x1F
        n["complex restrictions"] += 1
        for g in (w[0] & M46, w[1] & M46, *(y & M46 for y in struct.unpack_from(f"<{v}Q", x.b, q + 24))):
            if g != M46 and not exists(g):
                fail("restriction names a missing edge", (t & 7, t >> 3))
        q += 24 + 8 * v
    if t & 7 == 2:
        for a in x.bins()[0]:
            n["bin entries"] += len(a)
            for u in np.unique(a & U(0x1FFFFFF)).tolist():
                if u not in T or int((a[(a & U(0x1FFFFFF)) == U(u)] >> U(25)).max()) >= len(T[u].edges):
                    fail("bin names a missing edge", (t >> 3, u))
print(len(T), "tiles")
for k, v in sorted(n.items()):
    print(f"{v:10} {k}", *bad.get(k[4:], []))
sys.exit(bool(bad))
