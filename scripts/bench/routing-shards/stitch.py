#!/usr/bin/env python3
"""Stitches Valhalla graphs built from overlapping cuts into one.

    python3 -I stitch.py <out tiles dir> <lon,lat of the corner> nw=<tiles dir> ne=… sw=… se=…

Every tile comes from the shard that owns its level 0 cell (4x4 degrees; the cells of levels
1 and 2 nest in it). Then each reference from an owned tile into another owner's tile is
checked against that owner's version, and mapped to it where the ids differ:
  - a directed edge's end node (by position), its opposing edge index
  - the edge ids in complex turn restrictions (start node + place among its edges)
  - the edge bins (the search index) of a tile: entries of edges that another shard owns come
    from that shard's version of the tile
Then: one dataset id, new tile hashes where bytes changed, one build id.
"""
import collections, hashlib, os, struct, sys, time
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parent))
from tileset import *

U = np.uint64
stats = collections.Counter()
examples = collections.defaultdict(list)


def note(what, example=None):
    stats[what] += 1
    if example is not None and len(examples[what]) < 5:
        examples[what].append(example)


def fold_md5(data):
    """graphtilebuilder.cc fold_md5: std::hash<uint64_t> is the identity in libstdc++"""
    d = hashlib.md5(data).digest()
    lo, hi = int.from_bytes(d[:8], "big"), int.from_bytes(d[8:], "big")
    m = (1 << 64) - 1
    return (lo ^ ((hi + 0x9E3779B97F4A7C15 + ((lo << 12) & m) + (lo >> 4)) & m)) & ((1 << 48) - 1)


class Stitcher:
    def __init__(self, out, corner, shards):
        self.out, self.corner, self.sets = Path(out), corner, {k: TileSet(v) for k, v in shards.items()}
        self.col = int((corner[0] + 180) // 4)
        self.row = int((corner[1] + 90) // 4)
        assert self.col * 4 - 180 == corner[0] and self.row * 4 - 90 == corner[1], "not a level 0 corner"
        self.owned = {}
        for k, ts in self.sets.items():
            for t in ts.tiles:
                if self.owner(t) == k:
                    self.owned[t] = k
        self.by_pos = {}

    def owner(self, tile):
        c = cell(tile)
        k = ("n" if c // COLS[0] >= self.row else "s") + ("e" if c % COLS[0] >= self.col else "w")
        return k

    def node(self, shard, g):
        """The owner's id of the node that `shard` calls g."""
        t, i = tile_of(g), g >> 25
        mine, true = self.sets[shard].get(t), self.sets[self.owner(t)].get(t)
        if true is None:
            note("lost: owner has no such tile", (shard, t & 7, t >> 3))
            return None
        p = int(mine.nodes[i, 0]) & POS
        if i < len(true.nodes) and int(true.nodes[i, 0]) & POS == p:
            return g
        if t not in self.by_pos:
            d = collections.defaultdict(list)
            for j, q in enumerate(true.pos().tolist()):
                d[q].append(j)
            self.by_pos[t] = d
        found = self.by_pos[t].get(p, [])
        if len(found) != 1:
            note(f"lost: {len(found)} nodes at the position in the owner's tile", (shard, t & 7, t >> 3, i))
            return None
        return t | found[0] << 25

    def edge(self, shard, g):
        """The owner's id of the edge that `shard` calls g."""
        t, i = tile_of(g), g >> 25
        mine, true = self.sets[shard].get(t), self.sets[self.owner(t)].get(t)
        if true is None:
            note("lost: owner has no such tile", (shard, t & 7, t >> 3))
            return None
        n = int(np.searchsorted(mine.edge_index, i, "right")) - 1
        m = self.node(shard, t | n << 25)
        if m is None:
            return None
        k = i - int(mine.edge_index[n])
        m >>= 25
        same = lambda j: int(true.lengths()[j]) == int(mine.lengths()[i]) and true.wayid(j) == mine.wayid(i)
        s, c = int(true.edge_index[m]), int(true.edge_count[m])
        if k < c and same(s + k):
            return t | (s + k) << 25
        c = [j for j in range(s, s + c) if same(j)]
        if len(c) != 1:
            note(f"lost: {len(c)} matching edges at the owner's node", (shard, t & 7, t >> 3, i))
            return None
        return t | c[0] << 25

    def build(self, t, shard):
        """The bytes of owned tile t, repaired."""
        tile = self.sets[shard].get(t)
        b = bytearray(tile.b)
        e = tile.edges
        starts = tile.start_nodes()
        end = e[:, 0] & U(M46)
        end_tile = end & U(0x1FFFFFF)
        for u in np.unique(end_tile).tolist():
            other = self.owner(u)
            if other == shard:
                continue
            true = self.sets[other].get(u)
            lengths = tile.lengths()
            true_lengths = true.lengths() if true is not None else None
            for i in np.flatnonzero(end_tile == U(u)).tolist():
                stats["edges across a shard border"] += 1
                w = int(e[i, 0])
                g = w & M46
                n = self.node(shard, g)
                if n is None:
                    continue
                # the opposing edge, in the owner's tile, must lead back to this edge's start
                me = t | int(starts[i]) << 25
                s, c = int(true.edge_index[n >> 25]), int(true.edge_count[n >> 25])
                length, way = int(lengths[i]), tile.wayid(i)
                sc = int(e[i, 3]) , self.shortcut(tile, i)
                fits = [k for k in range(c) if int(true_lengths[s + k]) == length and true.wayid(s + k) == way
                        and self.shortcut(true, s + k) == sc[1]
                        and self.back(other, int(true.edges[s + k, 0]) & M46) == me]
                opp = (w >> 54) & 0x7F
                if opp in fits:
                    k = opp
                elif fits:
                    k = fits[-1]
                    note("opposing edge index changed", (shard, t & 7, t >> 3, i))
                else:
                    note("no opposing edge at the owner's node" + (" (shortcut)" if sc[1] else ""), (shard, t & 7, t >> 3, i, opp, c))
                    k = opp
                if n != g:
                    note("end node renumbered", (shard, t & 7, t >> 3, i))
                w = (w & ~(M46 | 0x7F << 54)) | n | k << 54
                struct.pack_into("<Q", b, tile.edges_at + 48 * i, w)
                if not sc[1]:
                    self.far_end(b, shard, other, t, tile, int(starts[i]), i, true, n >> 25)
        self.restrictions(b, tile, shard)
        if t & 7 == 2:
            b = self.bins(b, tile, t, shard)
        return b

    # what an edge knows about its end node: word, bits (baldr/directededge.h)
    FAR = {"restrictions": (0, 46, 8), "not_thru": (1, 63, 1), "traffic_signal": (3, 51, 1), "deadend": (3, 53, 1),
           "stop_sign": (3, 55, 1), "yield_sign": (3, 56, 1), "opp_local_idx": (5, 39, 7)}

    def far_end(self, b, shard, other, t, tile, node, i, true, end):
        """A ferry can end outside this shard's cut, where the harbour's roads are missing: take what
        depends on the end node from the end's owner, who has the whole ferry way too."""
        theirs = self.sets[other].get(t)
        if theirs is None:
            return note("the end's owner doesn't have the edge", (shard, t & 7, t >> 3, i))
        key = (t, other)
        if key not in self.by_pos:
            self.by_pos[key] = {p: j for j, p in enumerate(theirs.pos().tolist())}
        m = self.by_pos[key].get(int(tile.nodes[node, 0]) & POS)
        c = [] if m is None else [j for j in range(int(theirs.edge_index[m]), int(theirs.edge_index[m] + theirs.edge_count[m]))
             if theirs.wayid(j) == tile.wayid(i) and int(theirs.lengths()[j]) == int(tile.lengths()[i])]
        if len(c) > 1:
            twins = [j for j in range(int(tile.edge_index[node]), int(tile.edge_index[node] + tile.edge_count[node]))
                     if tile.wayid(j) == tile.wayid(i) and int(tile.lengths()[j]) == int(tile.lengths()[i])]
            if len(twins) == len(c):
                c = [c[twins.index(i)]]
        if len(c) != 1:
            return note(f"the end's owner has {len(c)} versions of the edge", (shard, t & 7, t >> 3, i))
        for name, (word, bit, size) in self.FAR.items():
            at, mask = tile.edges_at + 48 * i + 8 * word, ((1 << size) - 1) << bit
            (w,) = struct.unpack_from("<Q", b, at)
            v = int(theirs.edges[c[0], word]) & mask
            if w & mask != v:
                note(f"far end's {name} taken from its owner", (shard, t & 7, t >> 3, i, (w & mask) >> bit, v >> bit))
                struct.pack_into("<Q", b, at, (w & ~mask) | v)
        # density: the mean of both end nodes' (hierarchybuilder.cc)
        d = lambda x, n: int(x.nodes[n, 1]) >> 57 & 15
        at = tile.edges_at + 48 * i + 16
        (w,) = struct.unpack_from("<Q", b, at)
        new = (d(tile, node) + d(true, end)) // 2
        if (w >> 50 & 15) != new:
            note("density recomputed", (shard, t & 7, t >> 3, i, w >> 50 & 15, new))
            struct.pack_into("<Q", b, at, (w & ~(15 << 50)) | new << 50)

    @staticmethod
    def shortcut(tile, i):
        """is_shortcut_"""
        return bool(int(tile.edges[i, 5]) >> 60 & 1)

    def back(self, shard, g):
        o = self.owner(tile_of(g))
        if o == shard:
            return g
        return self.node(shard, g)

    def restrictions(self, b, tile, shard):
        off = tile.h["offsets"]
        p, stop = off["complex restrictions fwd"], off["edge info"]
        while p < stop:
            w0, w1, w2 = struct.unpack_from("<QQQ", b, p)
            vias = (w2 >> 16) & 0x1F
            for q in (p, p + 8, *(p + 24 + 8 * k for k in range(vias))):
                (w,) = struct.unpack_from("<Q", b, q)
                g = w & M46
                if g == M46 or self.owner(tile_of(g)) == shard:
                    continue
                stats["restriction ids across a shard border"] += 1
                m = self.edge(shard, g)
                if m is not None and m != g:
                    note("restriction edge renumbered")
                    struct.pack_into("<Q", b, q, (w & ~M46) | m)
            p += 24 + 8 * vias

    def bins(self, b, tile, t, shard):
        """Take the entries of other owners' edges from their version of this tile."""
        ids, cir = tile.bins()
        others = {k: ts.get(t).bins() for k, ts in self.sets.items() if k != shard and t in ts}
        # nothing of another owner in any version of this tile: as it is
        foreign = lambda s, sets: any(self.owner(u) != shard for u in np.unique(np.concatenate(sets) & U(0x1FFFFFF)).tolist())
        if not foreign(shard, ids) and not any(self.owner(u) == k for k, (oi, _) in others.items()
                                               for u in np.unique(np.concatenate(oi) & U(0x1FFFFFF)).tolist()):
            return b

        def own_cell(a):
            tiles, inv = np.unique(a & U(0x1FFFFFF), return_inverse=True)
            return np.array([self.owner(u) for u in tiles.tolist()])[inv]

        key = lambda x: (-(x & 7), (x >> 3) & 0x3FFFFF, x >> 25)
        new_ids, new_cir, changed = [], [], False
        for i in range(25):
            rows = []
            for k, (oi, oc) in [(shard, (ids, cir)), *others.items()]:
                if not len(oi[i]):
                    continue
                keep = own_cell(oi[i]) == k
                rows += zip(oi[i][keep].tolist(), oc[i][keep].tolist() if oc[i] is not None else [0] * int(keep.sum()))
            before = list(zip(ids[i].tolist(), cir[i].tolist() if cir[i] is not None else [0] * len(ids[i])))
            if sorted(rows) != sorted(before):
                changed = True
                note("edge bins changed")
                # own edges first, then those passing through, as mjolnir writes them
                rows.sort(key=lambda r: (tile_of(r[0]) != t, key(r[0])))
            else:
                rows = before
            new_ids += [r[0] for r in rows]
            new_cir += [r[1] for r in rows]
            if i == 0:
                ends = []
            ends.append(len(new_ids))
        if not changed:
            return b
        # the variable sections move; a new padding at the end (the tile is a multiple of 8)
        h, off = tile.h, tile.h["offsets"]
        old_after = tile.bins_at + tile.bin_ends[-1] * (12 if off["bounding circles"] else 8)
        n = len(new_ids)
        body = np.array(new_ids, "<u8").tobytes() + np.array(new_cir, "<u4").tobytes()
        shift = tile.bins_at + len(body) - old_after
        o = bytearray(b[: tile.bins_at]) + body + b[old_after:]
        o += b"\0" * (-len(o) % 8)
        struct.pack_into("<25I", o, 116, *ends)
        for at in (96, 100, 104, 108):  # complex restrictions fwd, rev, edge info, text list
            struct.pack_into("<I", o, at, struct.unpack_from("<I", b, at)[0] + shift)
        lane, pred, _, _ = struct.unpack_from("<IIII", b, 216)
        struct.pack_into("<IIII", o, 216, lane + shift, pred, len(o), tile.bins_at + 8 * n)
        return o

    def run(self):
        dataset = max(struct.unpack_from("<Q", self.sets[k].get(t).b, 32)[0] for t, k in self.owned.items())
        # tiles that exist only because another shard's edge passes through them
        passing = set()
        for k, ts in self.sets.items():
            for t in ts.tiles:
                if t not in self.owned and t & 7 == 2:
                    ids = ts.get(t).bins()[0]
                    if any(self.owner(int(x) & 0x1FFFFFF) == k for a in ids for x in a):
                        passing.add((t, k))
        for t, k in sorted(passing):
            note("tile only another shard has (edges passing through)", (t & 7, t >> 3))
            self.owned.setdefault(t, k)
        total, hashes, written = 0, 0, []
        for t, k in sorted(self.owned.items()):
            src = self.sets[k].get(t)
            b = self.build(t, k)
            if bytes(b[HEADER:]) != src.b[HEADER:]:
                stats["tiles changed by the repair"] += 1
                (c,) = struct.unpack_from("<Q", b, 88)
                struct.pack_into("<Q", b, 88, (c >> 48) << 48 | fold_md5(bytes(b[HEADER:])))
            struct.pack_into("<Q", b, 32, dataset)
            hashes += struct.unpack_from("<Q", b, 88)[0] & ((1 << 48) - 1)
            f = self.out / suffix(t & 7, t >> 3)
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b)
            written.append(f)
            total += len(b)
        hashes &= (1 << 64) - 1
        build = (hashes ^ hashes >> 16 ^ hashes >> 32 ^ hashes >> 48) & 0xFFFF
        for f in written:
            with open(f, "r+b") as o:
                o.seek(88 + 6)
                o.write(struct.pack("<H", build))
        print(f"{len(written)} tiles, {total / 1e6:.1f} MB")


def main():
    t0 = time.time()
    out, corner, *shards = sys.argv[1:]
    s = Stitcher(out, tuple(float(x) for x in corner.split(",")), dict(x.split("=", 1) for x in shards))
    print("tiles per shard (all / owned):", {k: (len(ts.tiles), sum(o == k for o in s.owned.values())) for k, ts in s.sets.items()})
    s.run()
    for k, v in sorted(stats.items()):
        print(f"{v:9} {k}", *examples.get(k, [])[:3])
    print(f"{time.time() - t0:.1f} s")
    sys.exit(any(k.startswith(("lost", "no opposing")) for k in stats))


main()
