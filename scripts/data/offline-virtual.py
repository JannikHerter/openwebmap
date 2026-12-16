#!/usr/bin/env python3
"""The Android app's offline region files as recipes ("virtual files", ADR 0018): which byte
ranges of the main archives, and which few bytes of their own, make up each file. The gateway
serves them assembled (apps/offline), byte for byte what build-offline.sh used to write:

  <id>.<build>.routing.tar      the region's tiles of data/valhalla/valhalla_tiles.tar, as Python's
                                tarfile writes them (headers here, the tiles' bytes from there)
  <id>.<build>.routing.tar.gz   the same packed: gzip members of each tile, packed once per graph
                                into a shared store, not once per region
  <id>.<build>.pmtiles          the region's tiles of data/tiles/basemap.pmtiles up to MAP_MAXZOOM,
                                as `pmtiles extract --bbox` cuts them (header and directories
                                here, the tiles' bytes from there)

A recipe is `<file>.virtual`: one line of JSON, then the bytes of its own (headers, directories):

  {"format": 1, "size": <bytes of the file>, "sources": [{"path": <relative to the recipe>,
   "size": <bytes>, "mtimeMs": <ms>}, …], "parts": [s, offset, length, s, offset, length, …]}

Each part is `length` bytes from `offset` of source `s` (-1: the recipe's own bytes after the
JSON line, -2: zeros). A source that no longer has its size and time is another file: the
server refuses the recipe instead of sending other bytes under the build's name.

The sources are the main archives, hard links in `<out>/.sources` named after their size and
time: the monthly update renames new archives into place, the links keep the old ones as long
as a listed build needs them (build-offline.sh removes links no recipe names), at no cost while
they are the live files.

  offline-virtual.py source <file> <out>/.sources <kind>      → the link's path (made if missing)
  offline-virtual.py routing <tar> <bbox> <recipe>             → the region's .routing.tar
  offline-virtual.py store <tar>                               → <tar>.packed + .packed.idx
  offline-virtual.py packed <tar> <routing recipe> <recipe>    → its .routing.tar.gz
  offline-virtual.py map <pmtiles> <bbox> <maxzoom> <recipe>   → the region's .pmtiles
  offline-virtual.py write <recipe> <file>                     → the file itself (checks, tests)
  offline-virtual.py size <recipe>                             → its size

Python's standard library only, like the rest of the build scripts.
"""

import bisect
import copy
import gzip
import hashlib
import json
import math
import os
import struct
import sys
import tarfile
import zlib
from multiprocessing import Pool

FORMAT = 1
OWN, ZEROS = -1, -2
# gzip members of the packed routing tiles: at most this much of the tar each (pack-routing.py's
# size: the app resumes a cut-off download at the end of the last whole member)
MEMBER = 4 << 20
LEVEL = 6


# ---- recipes ---------------------------------------------------------------------------------


class Recipe:
    def __init__(self):
        self.sources, self.parts, self.own, self.size = [], [], bytearray(), 0
        # what else the recipe says (the server reads only the keys above)
        self.extra = {}

    def source(self, path, recipe_path):
        real = os.path.realpath(path)
        for i, s in enumerate(self.sources):
            if s["_real"] == real:
                return i
        st = os.stat(path)
        self.sources.append(
            {
                "path": os.path.relpath(path, os.path.dirname(os.path.abspath(recipe_path))),
                "size": st.st_size,
                "mtimeMs": st.st_mtime_ns // 1_000_000,
                "_real": real,
            }
        )
        return len(self.sources) - 1

    def add(self, s, offset, length):
        if length <= 0:
            return
        last = self.parts[-1] if self.parts else None
        # (one part for what continues the last one)
        if last and last[0] == s and (s == ZEROS or last[1] + last[2] == offset):
            last[2] += length
        else:
            self.parts.append([s, offset if s != ZEROS else 0, length])
        self.size += length

    def literal(self, data):
        if not data:
            return
        if data.count(0) == len(data) and len(data) >= 64:
            self.add(ZEROS, 0, len(data))
            return
        self.add(OWN, len(self.own), len(data))
        self.own += data

    def save(self, path):
        head = {
            "format": FORMAT,
            "size": self.size,
            "sources": [{k: v for k, v in s.items() if not k.startswith("_")} for s in self.sources],
            "parts": [v for p in self.parts for v in p],
            **self.extra,
        }
        tmp = path + ".part"
        with open(tmp, "wb") as f:
            f.write(json.dumps(head, separators=(",", ":")).encode() + b"\n")
            f.write(self.own)
        os.replace(tmp, path)


def load(path):
    with open(path, "rb") as f:
        head = json.loads(f.readline())
        own = f.read()
    if head.get("format") != FORMAT:
        raise ValueError(f"{path}: not a recipe of format {FORMAT}")
    return head, own


def check_sources(path, head):
    base = os.path.dirname(os.path.abspath(path))
    files = []
    for s in head["sources"]:
        p = os.path.join(base, s["path"])
        st = os.stat(p)
        if st.st_size != s["size"] or st.st_mtime_ns // 1_000_000 != s["mtimeMs"]:
            raise ValueError(f"{p} changed since {path} was written")
        files.append(p)
    return files


def write(path, out):
    """The file the recipe describes (what the server sends), written out."""
    head, own = load(path)
    files = [open(p, "rb") for p in check_sources(path, head)]
    parts = head["parts"]
    done = 0
    with open(out + ".part", "wb") as f:
        for i in range(0, len(parts), 3):
            s, off, n = parts[i : i + 3]
            if s == OWN:
                f.write(own[off : off + n])
            elif s == ZEROS:
                f.write(bytes(n))
            else:
                src = files[s]
                src.seek(off)
                left = n
                while left:
                    chunk = src.read(min(left, 8 << 20))
                    if not chunk:
                        raise ValueError(f"{head['sources'][s]['path']} ends before {off + n}")
                    f.write(chunk)
                    left -= len(chunk)
            done += n
    if done != head["size"]:
        raise ValueError(f"{path}: parts make {done} bytes, not {head['size']}")
    os.replace(out + ".part", out)


# ---- the main archives, linked -----------------------------------------------------------------


def source(path, store_dir, kind):
    """A hard link to `path` in `store_dir`, named after its size and time (the same name for the
    same file: an existing one is used). Prints its path."""
    # the archive itself, also when `path` is a symbolic link to it: os.link links the symbolic
    # link itself before Python 3.13 on Linux, and the places container can't follow that one
    path = os.path.realpath(path)
    st = os.stat(path)
    ext = {"routing": ".tar", "map": ".pmtiles", "pois": ".pmtiles"}[kind]
    name = f"{kind}.{st.st_size:x}{st.st_mtime_ns:x}{ext}"
    link = os.path.join(store_dir, name)
    os.makedirs(store_dir, exist_ok=True)
    files = os.environ.get("OFFLINE_FILES", "0") != "0"
    if os.path.islink(link) and not files:
        # left by an OFFLINE_FILES=1 build that stopped: a recipe needs the file itself here
        os.unlink(link)
    if os.path.exists(link):
        if not os.path.samefile(link, path):
            ls = os.stat(link)
            if (ls.st_size, ls.st_mtime_ns) != (st.st_size, st.st_mtime_ns):
                sys.exit(f"{link} is another file than {path}")
    elif files:
        # files, not recipes: read once, right away (a symbolic link is enough)
        os.symlink(os.path.abspath(path), link + ".part")
        os.replace(link + ".part", link)
    else:
        # a hard link: no copy, and the archive stays when an update renames a new one into its
        # place (a symbolic link would follow, and not be found in the places container)
        try:
            os.link(path, link + ".part")
        except OSError as e:
            sys.exit(
                f"can't link {path} into {store_dir} ({e.strerror}): the data must be on one file system "
                "for recipes; OFFLINE_FILES=1 writes the files themselves"
            )
        os.replace(link + ".part", link)
    print(link)


# ---- routing tiles ---------------------------------------------------------------------------


def wanted_tiles(bbox):
    """The tiles build-offline.sh puts in a region's tar, in its order."""
    west, south, east, north = bbox
    # Valhalla's tile grid: 4° tiles on level 0 (motorways), 1° on level 1, 0.25° on level 2;
    # a tile's id counts columns west to east, rows south to north
    size_of = {0: 4.0, 1: 1.0, 2: 0.25}
    wanted = []
    for level, size in size_of.items():
        cols = round(360 / size)
        for row in range(int((south + 90) // size), int((north + 90) // size) + 1):
            for col in range(int((west + 180) // size), int((east + 180) // size) + 1):
                tile = f"{row * cols + col:0{9 if level == 2 else 6}d}"
                wanted.append(f"{level}/" + "/".join(tile[i : i + 3] for i in range(0, len(tile), 3)) + ".gph")
    return wanted


def tar_header(member):
    """The header Python's tarfile writes for `member` into a new archive (tarfile.open(…, "w"):
    its default format and encoding, as TarFile.addfile does)."""
    return copy.copy(member).tobuf(tarfile.DEFAULT_FORMAT, tarfile.ENCODING, "surrogateescape")


def tar_members(tar):
    with tarfile.open(tar) as src:
        return {m.name: m for m in src if m.isfile()}


def routing(tar, bbox, out):
    bbox = [float(v) for v in bbox.split(",")]
    members = tar_members(tar)
    r = Recipe()
    s = r.source(tar, out)
    tiles = []
    pad = b""
    for rel in wanted_tiles(bbox):
        m = members.get(rel)
        if m is None:
            continue
        r.literal(pad + tar_header(m))
        r.add(s, m.offset_data, m.size)
        pad = bytes(-m.size % tarfile.BLOCKSIZE)
        tiles.append(rel)
    count = len(tiles)
    # the tiles in their order, for the packed file
    r.extra["tiles"] = tiles
    if count == 0:
        sys.exit(f"no routing tiles for {bbox}: is the region inside the routing graph?")
    # the end: two empty blocks, then up to a whole record (TarFile.close)
    end = r.size + len(pad) + 2 * tarfile.BLOCKSIZE
    r.literal(pad + bytes(2 * tarfile.BLOCKSIZE) + bytes(-end % tarfile.RECORDSIZE))
    r.save(out)
    print(f"    {count} routing tiles, {r.size} bytes")


def _pack(job):
    tar, member = job
    with open(tar, "rb") as f:
        f.seek(member.offset_data)
        data = f.read(member.size)
    if len(data) != member.size:
        raise OSError(f"{tar} changed while it was packed")
    piece = tar_header(member) + data + bytes(-member.size % tarfile.BLOCKSIZE)
    out = []
    for i in range(0, len(piece), MEMBER):
        # wbits 31: a gzip member (no name, no time: the same bytes for the same tile)
        c = zlib.compressobj(LEVEL, zlib.DEFLATED, 31)
        out.append(c.compress(piece[i : i + MEMBER]) + c.flush())
    return member.name, len(piece), b"".join(out)


def store(tar):
    """Packs every tile of the graph once: <tar>.packed (each tile's header, bytes and padding as
    gzip members of at most MEMBER bytes each) and <tar>.packed.idx (JSON: name → offset,
    length in the packed file, length unpacked)."""
    members = tar_members(tar)
    jobs = [(tar, m) for name, m in sorted(members.items(), key=lambda kv: kv[1].offset) if name.endswith(".gph")]
    workers = int(os.environ.get("PACK_JOBS") or max(1, (os.cpu_count() or 2) // 2))
    idx, at, raw = {}, 0, 0
    with open(tar + ".packed.part", "wb") as f, Pool(workers) as pool:
        for name, n, packed in pool.imap(_pack, jobs, chunksize=1):
            f.write(packed)
            idx[name] = [at, len(packed), n]
            at += len(packed)
            raw += n
    st = os.stat(tar)
    with open(tar + ".packed.idx.part", "w", encoding="utf-8") as f:
        json.dump({"tar": {"size": st.st_size, "mtimeMs": st.st_mtime_ns // 1_000_000}, "level": LEVEL, "member": MEMBER, "tiles": idx}, f)
    os.replace(tar + ".packed.part", tar + ".packed")
    os.replace(tar + ".packed.idx.part", tar + ".packed.idx")
    print(f"    packed {len(idx)} tiles: {raw} → {at} bytes ({at / max(1, raw):.0%})")


def packed(tar, routing_recipe, out):
    """The region's .routing.tar.gz: its tiles' members from the store, in the tar's order, then
    the tar's end packed here. Unpacks to the bytes of the region's .routing.tar."""
    with open(tar + ".packed.idx", encoding="utf-8") as f:
        idx = json.load(f)
    st = os.stat(tar)
    if idx["tar"] != {"size": st.st_size, "mtimeMs": st.st_mtime_ns // 1_000_000}:
        sys.exit(f"{tar}.packed is of another {tar}: pack it again")
    head, _own = load(routing_recipe)
    r = Recipe()
    s = r.source(tar + ".packed", out)
    unpacked = 0
    # the region's tiles in the tar's order
    for name in head["tiles"]:
        at, length, raw = idx["tiles"][name]
        r.add(s, at, length)
        unpacked += raw
    # what follows the last tile: the padding of the last one is in its member, the rest (the
    # two empty blocks and the record's padding) here
    rest = head["size"] - unpacked
    tail = bytearray()
    for start in range(0, rest, MEMBER):
        c = zlib.compressobj(LEVEL, zlib.DEFLATED, 31)
        tail += c.compress(bytes(min(MEMBER, rest - start))) + c.flush()
    r.add(OWN, len(r.own), len(tail))
    r.own += tail
    r.save(out)
    print(f"    packed {head['size']} → {r.size} bytes ({r.size / head['size']:.0%})")


# ---- the map ---------------------------------------------------------------------------------
# A port of go-pmtiles 1.31.2's `extract --bbox` (pmtiles/extract.go, directory.go): the same
# tiles in the same order, the same header and directories. Only the gzip of the directories is
# zlib's, not Go's: other bytes for the same entries (checked: scripts/data/test/
# offline-virtual.test.ts compares the entries with `pmtiles extract`'s).

HEADER_LEN = 127


def zxy_to_id(z, x, y):
    acc = ((1 << (z * 2)) - 1) // 3
    n = z - 1
    s = 1 << n if z > 0 else 0
    while s > 0:
        rx, ry = s & x, s & y
        acc += ((3 * rx) ^ ry) << n
        if ry == 0:
            if rx:
                x = s - 1 - x
                y = s - 1 - y
            x, y = y, x
        s >>= 1
        n -= 1
    return acc


def parent_id(i):
    z = ((3 * i + 1).bit_length() - 1) // 2
    acc = ((1 << (z * 2)) - 1) // 3
    parent_acc = ((1 << ((z - 1) * 2)) - 1) // 3
    return parent_acc + (i - acc) // 4


def id_zoom(i):
    return ((3 * i + 1).bit_length() - 1) // 2


def read_header(b):
    if b[:7] != b"PMTiles" or b[7] != 3:
        raise ValueError("not a PMTiles archive of version 3")
    q = struct.unpack_from("<11Q", b, 8)
    keys = ["root_offset", "root_length", "metadata_offset", "metadata_length", "leaf_offset", "leaf_length",
            "data_offset", "data_length", "addressed", "entries", "contents"]
    h = dict(zip(keys, q))
    h["clustered"], h["internal"], h["tile_compression"], h["tile_type"], h["min_zoom"], h["max_zoom"] = b[96:102]
    h["min_lon"], h["min_lat"], h["max_lon"], h["max_lat"] = struct.unpack_from("<4i", b, 102)
    h["center_zoom"] = b[118]
    h["center_lon"], h["center_lat"] = struct.unpack_from("<2i", b, 119)
    return h


def write_header(h):
    b = bytearray(HEADER_LEN)
    b[0:7] = b"PMTiles"
    b[7] = 3
    struct.pack_into("<11Q", b, 8, h["root_offset"], h["root_length"], h["metadata_offset"], h["metadata_length"],
                     h["leaf_offset"], h["leaf_length"], h["data_offset"], h["data_length"], h["addressed"],
                     h["entries"], h["contents"])
    b[96] = 1 if h["clustered"] else 0
    b[97:102] = bytes([h["internal"], h["tile_compression"], h["tile_type"], h["min_zoom"], h["max_zoom"]])
    struct.pack_into("<4i", b, 102, h["min_lon"], h["min_lat"], h["max_lon"], h["max_lat"])
    b[118] = h["center_zoom"]
    struct.pack_into("<2i", b, 119, h["center_lon"], h["center_lat"])
    return bytes(b)


def uvarints(data):
    out, v, shift = [], 0, 0
    for byte in data:
        v |= (byte & 0x7F) << shift
        if byte < 0x80:
            out.append(v)
            v, shift = 0, 0
        else:
            shift += 7
    return out


def uvarint(v, out):
    while v >= 0x80:
        out.append((v & 0x7F) | 0x80)
        v >>= 7
    out.append(v)


def decode_entries(data, internal):
    if internal == 2:
        data = gzip.decompress(data)
    elif internal != 1:
        raise ValueError(f"internal compression {internal} not supported")
    v = uvarints(data)
    n = v[0]
    ids, runs, lengths, offs = v[1 : 1 + n], v[1 + n : 1 + 2 * n], v[1 + 2 * n : 1 + 3 * n], v[1 + 3 * n : 1 + 4 * n]
    entries, last = [], 0
    for i in range(n):
        last += ids[i]
        if i > 0 and offs[i] == 0:
            off = entries[-1][1] + entries[-1][2]
        else:
            off = offs[i] - 1
        entries.append((last, off, lengths[i], runs[i]))
    return entries


def encode_entries(entries):
    """The directory's bytes (unpacked), as SerializeEntries writes them."""
    b = bytearray()
    uvarint(len(entries), b)
    last = 0
    for e in entries:
        uvarint(e[0] - last, b)
        last = e[0]
    for e in entries:
        uvarint(e[3], b)
    for e in entries:
        uvarint(e[2], b)
    for i, e in enumerate(entries):
        if i > 0 and e[1] == entries[i - 1][1] + entries[i - 1][2]:
            uvarint(0, b)
        else:
            uvarint(e[1] + 1, b)
    return bytes(b)


def gz(data):
    # level 9 like go-pmtiles (gzip.BestCompression); no name, no time
    c = zlib.compressobj(9, zlib.DEFLATED, 31)
    return c.compress(data) + c.flush()


def build_directories(entries, target_root_len, internal):
    # The header's internal compression covers both directories and the metadata we copy.
    def serialize(directory):
        data = encode_entries(directory)
        return gz(data) if internal == 2 else data

    if len(entries) < 16384:
        root = serialize(entries)
        if len(root) <= target_root_len:
            return root, b""
    leaf_size = max(len(entries) / 3500, 4096.0)
    while True:
        size = int(leaf_size)
        root_entries, leaves = [], bytearray()
        for i in range(0, len(entries), size):
            ser = serialize(entries[i : i + size])
            root_entries.append((entries[i][0], len(leaves), len(ser), 0))
            leaves += ser
        root = serialize(root_entries)
        if len(root) <= target_root_len:
            return root, bytes(leaves)
        # (Go multiplies a float32)
        leaf_size = struct.unpack("f", struct.pack("f", leaf_size * 1.2))[0]


def lonlat_fraction(lon, lat, z):
    n = 1 << z
    x = (lon + 180.0) / 360.0 * n
    siny = math.sin(lat * math.pi / 180.0)
    y = (0.5 - math.log((1 + siny) / (1 - siny)) / (4 * math.pi)) * n
    return x, y


def relevant_tiles(bbox, maxzoom):
    """The tiles of the box at maxzoom (its boundary and interior, as bitmapMultiPolygon finds
    them for a rectangle), with all their parents (generalizeOr to zoom 0): a sorted list."""
    west, south, east, north = bbox
    x0, y0 = lonlat_fraction(west, north, maxzoom)
    x1, y1 = lonlat_fraction(east, south, maxzoom)
    n = 1 << maxzoom
    clamp = lambda v: min(max(int(v), 0), n - 1)  # noqa: E731
    tiles = {zxy_to_id(maxzoom, x, y) for x in range(clamp(x0), clamp(x1) + 1) for y in range(clamp(y0), clamp(y1) + 1)}
    level = tiles
    for _ in range(maxzoom):
        level = {parent_id(t) for t in level}
        tiles |= level
    return sorted(tiles)


def relevant_entries(tiles, maxzoom, directory):
    last_tile = zxy_to_id(maxzoom + 1, 0, 0)
    contains = set(tiles)

    def intersects(a, b):
        i = bisect.bisect_left(tiles, a)
        return i < len(tiles) and tiles[i] < b

    found, leaves = [], []
    for i, (tid, off, length, run) in enumerate(directory):
        if run == 0:
            end = last_tile if i == len(directory) - 1 else directory[i + 1][0]
            if intersects(tid, end):
                leaves.append((tid, off, length, run))
        elif run == 1:
            if tid in contains:
                found.append((tid, off, length, run))
        else:
            cur, cur_run = tid, 0
            for y in range(tid, tid + run):
                if y in contains:
                    if cur_run == 0:
                        cur, cur_run = y, 1
                    else:
                        cur_run += 1
                else:
                    if cur_run > 0:
                        found.append((cur, off, length, cur_run))
                    cur_run = 0
            if cur_run > 0:
                found.append((cur, off, length, cur_run))
    return found, leaves


def map_recipe(pmtiles, bbox_text, maxzoom, out):
    bbox = [float(v) for v in bbox_text.split(",")]
    with open(pmtiles, "rb") as f:
        h = read_header(f.read(HEADER_LEN))
        if not h["clustered"]:
            sys.exit("source archive must be clustered for extracts")
        minzoom = h["min_zoom"]
        maxzoom = min(int(maxzoom), h["max_zoom"])
        f.seek(h["root_offset"])
        root = decode_entries(f.read(h["root_length"]), h["internal"])
        tiles = relevant_tiles(bbox, maxzoom)
        # (minzoom > 0: generalizeOr stops there; the basemap starts at 0)
        if minzoom > 0:
            tiles = [t for t in tiles if id_zoom(t) >= minzoom]
        entries, leaves = relevant_entries(tiles, maxzoom, root)
        for _tid, off, length, _run in leaves:
            f.seek(h["leaf_offset"] + off)
            more, deeper = relevant_entries(tiles, maxzoom, decode_entries(f.read(length), h["internal"]))
            if deeper:
                sys.exit("leaf directories of more than one level are not supported")
            entries += more
        f.seek(h["metadata_offset"])
        metadata = f.read(h["metadata_length"])
    entries.sort(key=lambda e: e[0])
    # reencodeEntries: new offsets in order, a tile's bytes once (runs and repeats point back)
    reencoded, ranges, seen, dst, addressed = [], [], {}, 0, 0
    for tid, off, length, run in entries:
        if off in seen:
            reencoded.append((tid, seen[off], length, run))
        else:
            if ranges and ranges[-1][0] + ranges[-1][2] == off:
                ranges[-1][2] += length
            else:
                ranges.append([off, dst, length])
            reencoded.append((tid, dst, length, run))
            seen[off] = dst
            dst += length
        addressed += run
    root_bytes, leaf_bytes = build_directories(reencoded, 16384 - HEADER_LEN, h["internal"])
    west, south, east, north = bbox
    center_lon = (west + east) / 2
    if west > east:
        center_lon = (west + east + 360) / 2
        if center_lon > 180:
            center_lon -= 360
    n = dict(h)
    n.update(
        min_lon=int(west * 10000000), min_lat=int(south * 10000000), max_lon=int(east * 10000000), max_lat=int(north * 10000000),
        center_lon=int(center_lon * 10000000), center_lat=int((south + north) / 2 * 10000000),
        root_offset=HEADER_LEN, root_length=len(root_bytes),
    )
    n["metadata_offset"] = n["root_offset"] + n["root_length"]
    n["leaf_offset"] = n["metadata_offset"] + n["metadata_length"]
    n["leaf_length"] = len(leaf_bytes)
    n["data_offset"] = n["leaf_offset"] + n["leaf_length"]
    n.update(data_length=dst, addressed=addressed, entries=len(entries), contents=len(seen), max_zoom=maxzoom, min_zoom=minzoom)
    n["center_zoom"] = min(max(n["center_zoom"], minzoom), maxzoom)
    r = Recipe()
    r.literal(write_header(n) + root_bytes + metadata + leaf_bytes)
    s = r.source(pmtiles, out)
    for src_off, _dst, length in ranges:
        r.add(s, h["data_offset"] + src_off, length)
    if r.size != n["data_offset"] + dst:
        raise AssertionError("the parts don't make the archive")
    r.save(out)
    print(f"    {len(entries)} map tiles up to zoom {maxzoom}, {r.size} bytes")


def main():
    cmd, args = (sys.argv[1], sys.argv[2:]) if len(sys.argv) > 1 else ("", [])
    commands = {
        "source": (3, source),
        "routing": (3, routing),
        "store": (1, store),
        "packed": (3, packed),
        "map": (4, map_recipe),
        "write": (2, write),
        "size": (1, lambda p: print(load(p)[0]["size"])),
    }
    if cmd not in commands or len(args) != commands[cmd][0]:
        sys.exit(__doc__)
    commands[cmd][1](*args)


if __name__ == "__main__":
    main()
