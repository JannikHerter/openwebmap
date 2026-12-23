"""Reads loose Valhalla 3.9.3 tiles (a valhalla_tiles folder) with numpy. Layout: baldr/*.h."""
import mmap, os, struct, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).parent))
from valhalla_tiles import header, HEADER, NODE, TRANSITION, EDGE, ACCESS, SIGN, LANES, ADMIN

SIZE = {0: 4.0, 1: 1.0, 2: 0.25}
COLS = {lv: int(360 / s) for lv, s in SIZE.items()}
M46 = (1 << 46) - 1
POS = (1 << 52) - 1


def suffix(level, tid):
    digits = max(3 * -(-len(str(COLS[level] * int(180 / SIZE[level]) - 1)) // 3), 3)
    s = str(tid).zfill(digits)
    return f"{level}/" + "/".join(s[i : i + 3] for i in range(0, len(s), 3)) + ".gph"


def split(g):
    """GraphId -> level, tileid, id"""
    return g & 7, (g >> 3) & 0x3FFFFF, (g >> 25) & 0x1FFFFF


def tile_of(g):
    return int(g) & 0x1FFFFFF


def cell(tile):
    """The level 0 cell (4 degrees) a tile lies in; tile = level | tileid << 3."""
    lv, tid = tile & 7, tile >> 3
    per = COLS[lv] // COLS[0]
    return (tid // COLS[lv] // per) * COLS[0] + (tid % COLS[lv]) // per


def cell_at(lon, lat):
    return int((lat + 90) // 4) * COLS[0] + int((lon + 180) // 4)


class Tile:
    def __init__(self, path):
        with open(path, "rb") as f:
            self.b = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
        self.h = h = header(self.b)
        p = HEADER
        self.nodes = np.frombuffer(self.b, "<u8", h["nodes"] * 4, p).reshape(-1, 4)
        p += h["nodes"] * NODE + h["transitions"] * TRANSITION
        self.edges_at = p
        self.edges = np.frombuffer(self.b, "<u8", h["edges"] * 6, p).reshape(-1, 6)
        p += h["edges"] * (EDGE + (8 if h["has_ext"] else 0)) + h["access"] * ACCESS + h["signs"] * SIGN
        p += h["turnlanes"] * LANES + h["admins"] * ADMIN
        self.bins_at = p
        self.bin_ends = struct.unpack_from("<25I", self.b, 116)
        self.edge_index = ((self.nodes[:, 1]) & 0x1FFFFF).astype(np.int64)
        self.edge_count = ((self.nodes[:, 1] >> np.uint64(21)) & np.uint64(0x7F)).astype(np.int64)

    def pos(self):
        return self.nodes[:, 0] & np.uint64(POS)

    def start_nodes(self):
        """The start node's index of every edge."""
        return np.repeat(np.arange(len(self.nodes)), self.edge_count)

    def lengths(self):
        return (self.edges[:, 4] >> np.uint64(32)) & np.uint64(0xFFFFFF)

    def wayid(self, i):
        o = self.h["offsets"]["edge info"] + (int(self.edges[i, 1]) & 0x1FFFFFF)
        w0, w1, w2 = struct.unpack_from("<III", self.b, o)
        return w0 | (w1 >> 24) << 32 | ((w2 >> 20) & 0xFF) << 40

    def bins(self):
        """25 arrays of edge ids, 25 arrays of circles (4 bytes each, or None)"""
        n = self.bin_ends[-1]
        ids = np.frombuffer(self.b, "<u8", n, self.bins_at)
        cir = np.frombuffer(self.b, "<u4", n, self.bins_at + 8 * n) if self.h["offsets"]["bounding circles"] else None
        starts = (0,) + self.bin_ends[:-1]
        return ([ids[s:e] for s, e in zip(starts, self.bin_ends)],
                [cir[s:e] if cir is not None else None for s, e in zip(starts, self.bin_ends)])


class TileSet:
    def __init__(self, root):
        self.root = Path(root)
        self.tiles, self.cache = {}, {}
        for lv in (0, 1, 2):
            for p in (self.root / str(lv)).rglob("*.gph"):
                self.tiles[lv | int("".join(p.relative_to(self.root / str(lv)).with_suffix("").parts)) << 3] = p

    def __contains__(self, t):
        return t in self.tiles

    def get(self, t):
        if t not in self.tiles:
            return None
        if t not in self.cache:
            self.cache[t] = Tile(self.tiles[t])
        return self.cache[t]
