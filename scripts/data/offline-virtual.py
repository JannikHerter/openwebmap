#!/usr/bin/env python3
"""The Android app's offline region files as recipes ("virtual files", ADR 0018): which byte
ranges of the main archives, and which few bytes of their own, make up each file. The gateway
serves them assembled (apps/offline), byte for byte what build-offline.sh used to write:

  <id>.<build>.routing.tar.gz   the region's tiles of data/valhalla/valhalla_tiles.tar: gzip members
                                of each tile, packed once per graph into a shared store, not once
                                per region
  <id>.<build>.routing.tar      the same unpacked, as Python's tarfile writes it (apps up to 0.3):
                                the server unpacks the store's members while it sends them
  <id>.<build>.pmtiles          the region's tiles of data/tiles/basemap.pmtiles up to MAP_MAXZOOM,
                                as `pmtiles extract --bbox` cuts them (header and directories
                                here, the tiles' bytes from there)
  <id>.<build>.<layer>.pmtiles  the same of a smaller archive: the extra POIs (pois) and the themes
                                (themes.sh), where the region has any of their tiles

A recipe is `<file>.virtual`: one line of JSON, then the bytes of its own (headers, directories):

  {"format": 1, "size": <bytes of the file>, "sources": [{"path": <relative to the recipe>,
   "size": <bytes>, "mtimeMs": <ms>}, …], "parts": [s, offset, length, s, offset, length, …]}

Each part is `length` bytes from `offset` of source `s` (-1: the recipe's own bytes after the
JSON line, -2: zeros). In format 2 a source can say `"gzip": true`: a part of it is the first
`length` bytes that the gzip members from `offset` on unpack to. A source that no longer has its
size and time is another file: the server refuses the recipe instead of sending other bytes under
the build's name.

The sources are in `<out>/.sources`, named after the size and time of the main archive: a hard
link to each map (the monthly update renames new archives into place, the links keep the old ones
as long as a listed build needs them, at no cost while they are the live files), and the packed
store of the routing graph. The graph itself isn't needed there: an old one goes with the swap,
and it may be on another file system (packed-files.sh). build-offline.sh removes what no recipe
names.

  offline-virtual.py source <file> <out>/.sources <kind>      → the source's path (a map: linked)
  offline-virtual.py store <graph> <source>                    → <source>.packed + .packed.idx
  offline-virtual.py routing <graph or source> <bbox> <recipe> → the region's .routing.tar
  offline-virtual.py packed <source> <routing recipe> <recipe> → its .routing.tar.gz
  offline-virtual.py map <pmtiles> <bbox> <maxzoom> <recipe>   → the region's .pmtiles
  offline-virtual.py layer <pmtiles> <bbox> <maxzoom> <recipe> → extra POIs or a theme, if any here
  offline-virtual.py check-search <file> <id> <bbox>           → check a new search database
  offline-virtual.py write <recipe> <file>                     → the file itself (checks, tests)
  offline-virtual.py size <recipe>                             → its size

Python's standard library only, like the rest of the build scripts.
"""

import bisect
import copy
import ctypes
import gzip
import hashlib
import json
import math
import mmap
import multiprocessing
import os
import sqlite3
import struct
import sys
import tarfile
import threading
import zlib
from collections import deque
from concurrent.futures import ProcessPoolExecutor
from contextlib import closing, contextmanager
from itertools import groupby
from pathlib import Path

FORMATS = (1, 2)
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

    def source(self, path, recipe_path, packed=False):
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
                **({"gzip": True} if packed else {}),
                "_real": real,
            }
        )
        return len(self.sources) - 1

    def add(self, s, offset, length):
        if length < 0 or offset < 0:
            raise ValueError("negative byte range in offline recipe")
        packed = s >= 0 and self.sources[s].get("gzip")
        # (of a packed source only the start is known here: its length is that of the unpacked bytes)
        if s >= 0 and (offset if packed else offset + length) > self.sources[s]["size"]:
            raise ValueError(f"{self.sources[s]['path']} ends before {offset + length}")
        if length == 0:
            return
        last = self.parts[-1] if self.parts else None
        # (one part for what continues the last one)
        if last and last[0] == s and not packed and (s == ZEROS or last[1] + last[2] == offset):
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
            # (a service from before packed sources must refuse the recipe, not send packed bytes)
            "format": 2 if any(s.get("gzip") for s in self.sources) else 1,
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
    if head.get("format") not in FORMATS:
        raise ValueError(f"{path}: not a recipe of a known format")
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
                if head["sources"][s].get("gzip"):
                    src = gzip.GzipFile(fileobj=src)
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


def graph_source(path, stem):
    """Where the packed store of the routing graph `path` is, or will be (`<this>.packed`): named
    after the graph's size and time. Another graph can have both (a transfer preserves them), so the
    store's index says which one it was packed from."""
    def of_this_graph(name):
        try:
            with open(name + ".packed.idx", encoding="utf-8") as f:
                known = json.load(f).get("fingerprint")
        except FileNotFoundError:
            # not packed yet, or by a run cut short: `store` writes both files anew
            return True
        if known:
            return known == fingerprint(path)
        # a store from before the fingerprints: of the graph whose hard link is still beside it
        if not (os.path.exists(name) and os.path.samefile(name, path)):
            return False
        with open(name + ".packed.idx", encoding="utf-8") as f:
            idx = json.load(f)
        with open(name + ".packed.idx.part", "w", encoding="utf-8") as f:
            json.dump({**idx, "fingerprint": fingerprint(path)}, f)
        os.replace(name + ".packed.idx.part", name + ".packed.idx")
        return True

    name = stem + ".tar"
    # (a single hexadecimal component: OfflineCorridors finds the stores by it)
    return name if of_this_graph(name) else f"{stem}{fingerprint(path)}.tar"


def fingerprint(tar):
    """Tells two routing graphs apart, also of one size and time: every tile's name and size and
    its first bytes (its header and nodes)."""
    h = hashlib.sha256()
    # (unbuffered and at random: little per tile goes into the page cache, not what follows too)
    with open(tar, "rb", buffering=0) as f:
        os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_RANDOM)
        for m in tar_members(tar).values():
            f.seek(m.offset_data)
            h.update(f"{m.name} {m.size}\n".encode())
            h.update(f.read(min(m.size, 4096)))
    return h.hexdigest()[:16]


def source(path, store_dir, kind):
    """The path in `store_dir` of the main archive `path`, named after its size and time (the same
    name for the same file). A map is a hard link there, made if missing; of the routing graph only
    the packed store is kept (graph_source)."""
    # the archive itself, also when `path` is a symbolic link to it: os.link links the symbolic
    # link itself before Python 3.13 on Linux, and the places container can't follow that one
    path = os.path.realpath(path)
    st = os.stat(path)
    ext = ".tar" if kind == "routing" else ".pmtiles"
    stem = os.path.join(store_dir, f"{kind}.{st.st_size:x}{st.st_mtime_ns:x}")
    link = stem + ext
    os.makedirs(store_dir, exist_ok=True)
    files = os.environ.get("OFFLINE_FILES", "0") != "0"
    if kind == "routing":
        # files, not recipes: cut from the graph itself, right away
        print(path if files else graph_source(path, stem))
        return
    # A transfer can preserve another archive's length and timestamp. Never
    # replace the hard link of a published recipe or reuse its packed tiles.
    # Keep using the distinct link after the older build has been cleaned up.
    # OfflineCorridors discovers archives by a single hexadecimal component.
    # Hard links share a filesystem, so the inode alone distinguishes them.
    distinct = f"{stem}{st.st_ino:016x}{ext}"
    if os.path.lexists(distinct) or (os.path.exists(link) and not os.path.samefile(link, path)):
        link = distinct
    if os.path.islink(link) and not files:
        # left by an OFFLINE_FILES=1 build that stopped: a recipe needs the file itself here
        os.unlink(link)
    if os.path.exists(link):
        if not os.path.samefile(link, path):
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
    with open(tar, "rb", buffering=0) as f, tarfile.open(fileobj=f) as src:
        os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_RANDOM)
        return {m.name: m for m in src if m.isfile()}


def routing(tar, bbox, out):
    """The region's .routing.tar: of the packed store, or (OFFLINE_FILES=1) of the graph itself."""
    bbox = [float(v) for v in bbox.split(",")]
    if os.path.exists(tar + ".packed.idx"):
        routing_of_store(tar, bbox, out)
        return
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
    if not any(t.startswith("2/") and members[t].size for t in tiles):
        sys.exit(f"no local routing tiles for {bbox}: is the region inside the routing graph?")
    r.literal(pad)
    r.literal(tar_end(r.size))
    r.save(out)
    print(f"    {count} routing tiles, {r.size} bytes")


def tar_end(size):
    """What TarFile.close writes after `size` bytes: two empty blocks, then up to a whole record."""
    end = size + 2 * tarfile.BLOCKSIZE
    return bytes(2 * tarfile.BLOCKSIZE) + bytes(-end % tarfile.RECORDSIZE)


def routing_of_store(tar, bbox, out):
    with open(tar + ".packed.idx", encoding="utf-8") as f:
        idx = json.load(f)["tiles"]
    r = Recipe()
    s = r.source(tar + ".packed", out, packed=True)
    tiles = [rel for rel in wanted_tiles(bbox) if rel in idx]
    # (a tile's members unpack to its header and at least one block of padded bytes)
    if not any(t.startswith("2/") and idx[t][2] > tarfile.BLOCKSIZE for t in tiles):
        sys.exit(f"no local routing tiles for {bbox}: is the region inside the routing graph?")
    for rel in tiles:
        at, _length, raw = idx[rel]
        r.add(s, at, raw)
    r.extra["tiles"] = tiles
    r.literal(tar_end(r.size))
    r.save(out)
    print(f"    {len(tiles)} routing tiles, {r.size} bytes")


DROP = 64 << 20  # how much of the written file may be in memory


def cached(f, start, end):
    """Which pages of this part of a file are in the page cache (mincore(2): a byte each, bit 0). The
    kernel tells it only to who may write the file, to others all of them look cached."""
    libc = ctypes.CDLL(None, use_errno=True)
    libc.mmap.restype = ctypes.c_void_p
    libc.mmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_long]
    libc.munmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
    libc.mincore.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_char_p]
    size = end - start
    at = libc.mmap(None, size, mmap.PROT_READ, mmap.MAP_SHARED, f.fileno(), start)
    if at == ctypes.c_void_p(-1).value:
        raise OSError(ctypes.get_errno(), "mmap failed")
    try:
        pages = ctypes.create_string_buffer(-(-size // mmap.PAGESIZE))
        if libc.mincore(at, size, pages):
            raise OSError(ctypes.get_errno(), "mincore failed")
        return pages.raw
    finally:
        libc.munmap(at, size)


@contextmanager
def passing(f, start, length):
    """Reads this part of a file without leaving it in the page cache: tens of GB that are read once
    push out what the live services need. What was there before stays: the router's own warm-up
    (infra/valhalla/warm-up.py) has loaded parts of the same graph."""
    if not length:
        yield
        return
    # (no reading ahead: what comes after it would look as if it had been there)
    os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_RANDOM)
    first = start // mmap.PAGESIZE
    before = cached(f, first * mmap.PAGESIZE, start + length)
    yield
    page = 0
    for there, run in groupby(before, lambda flags: flags & 1):
        n = len(list(run))
        if not there:
            os.posix_fadvise(f.fileno(), (first + page) * mmap.PAGESIZE, n * mmap.PAGESIZE, os.POSIX_FADV_DONTNEED)
        page += n


def _pack(job):
    tar, member = job
    out, length, left = [], 0, member.size
    piece, padding = bytearray(tar_header(member)), bytes(-member.size % tarfile.BLOCKSIZE)
    # (unbuffered: a buffer reads on into the next tile)
    with open(tar, "rb", buffering=0) as f, passing(f, member.offset_data, member.size):
        f.seek(member.offset_data)
        # (never the whole tile unpacked: several are packed at once)
        while left or piece:
            while left and len(piece) < MEMBER:
                data = f.read(min(left, MEMBER - len(piece)))
                if not data:
                    raise OSError(f"{tar} changed while it was packed")
                piece += data
                left -= len(data)
            if not left:
                piece += padding
                padding = b""
            # wbits 31: a gzip member (no name, no time: the same bytes for the same tile)
            c = zlib.compressobj(LEVEL, zlib.DEFLATED, 31)
            out.append(c.compress(piece[:MEMBER]) + c.flush())
            length += len(piece[:MEMBER])
            del piece[:MEMBER]
    return member.name, length, b"".join(out)


def follow_parent():
    """A worker ends with the build, also when that is killed: it would keep build-offline.sh's lock."""
    threading.Thread(target=lambda: (multiprocessing.parent_process().join(), os._exit(1)), daemon=True).start()


def in_order(pool, function, jobs, ahead):
    """The results one after the other, and at most `ahead` of them wait for a slow disk."""
    waiting = deque()
    for job in jobs:
        waiting.append(pool.submit(function, job))
        if len(waiting) >= ahead:
            yield waiting.popleft().result()
    while waiting:
        yield waiting.popleft().result()


def store(tar, out):
    """Packs every tile of the graph once: <out>.packed (each tile's header, bytes and padding as
    gzip members of at most MEMBER bytes each) and <out>.packed.idx (JSON: name → offset,
    length in the packed file, length unpacked)."""
    if os.stat(tar).st_uid != os.geteuid() and not os.access(tar, os.W_OK):
        print(f"    {tar} isn't this user's: packing it fills the page cache")
    before = os.stat(tar), fingerprint(tar)
    members = tar_members(tar)
    jobs = [(tar, m) for name, m in sorted(members.items(), key=lambda kv: kv[1].offset) if name.endswith(".gph")]
    workers = int(os.environ.get("PACK_JOBS") or max(1, (os.cpu_count() or 2) // 2))
    idx, at, raw = {}, 0, 0
    with open(out + ".packed.part", "wb") as f, ProcessPoolExecutor(workers, initializer=follow_parent) as pool:
        for name, n, packed in in_order(pool, _pack, jobs, 2 * workers):
            f.write(packed)
            if at // DROP != (at + len(packed)) // DROP:
                f.flush()
                os.fdatasync(f.fileno())  # (only what is on the disk can leave the memory)
                os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)
            idx[name] = [at, len(packed), n]
            at += len(packed)
            raw += n
    st = os.stat(tar)
    if (st.st_size, st.st_mtime_ns, fingerprint(tar)) != (before[0].st_size, before[0].st_mtime_ns, before[1]):
        sys.exit(f"{tar} changed while it was packed")
    with open(out + ".packed.idx.part", "w", encoding="utf-8") as f:
        json.dump({"tar": {"size": st.st_size, "mtimeMs": st.st_mtime_ns // 1_000_000}, "fingerprint": before[1], "level": LEVEL, "member": MEMBER, "tiles": idx}, f)
    os.replace(out + ".packed.part", out + ".packed")
    os.replace(out + ".packed.idx.part", out + ".packed.idx")
    print(f"    packed {len(idx)} tiles: {raw} → {at} bytes ({at / max(1, raw):.0%})")


def packed(tar, routing_recipe, out):
    """The region's .routing.tar.gz: its tiles' members from the store, in the tar's order, then
    the tar's end packed here. Unpacks to the bytes of the region's .routing.tar."""
    with open(tar + ".packed.idx", encoding="utf-8") as f:
        idx = json.load(f)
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


def zoom_offset(z):
    return ((1 << (z * 2)) - 1) // 3


def zxy_to_id(z, x, y):
    acc = zoom_offset(z)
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


def tile_ranges(bbox, minzoom, maxzoom):
    """Sorted, disjoint half-open tile id ranges for a box and all its parent tiles.

    At each zoom, PMTiles orders tiles along a Hilbert curve. A square's descendants
    at a given deeper zoom form a single interval there. Walk only the squares the
    boundary crosses. This keeps the selection proportional to the perimeter.
    """
    west, south, east, north = bbox
    x0, y0 = lonlat_fraction(west, north, maxzoom)
    x1, y1 = lonlat_fraction(east, south, maxzoom)
    n = 1 << maxzoom
    clamp = lambda v: min(max(int(v), 0), n - 1)  # noqa: E731
    x0, y0, x1, y1 = map(clamp, (x0, y0, x1, y1))
    if x0 > x1 or y0 > y1:
        return [], []
    selected = []

    def visit(z, x, y):
        side = 1 << (maxzoom - z)
        left, top = x * side, y * side
        right, bottom = left + side - 1, top + side - 1
        if left > x1 or right < x0 or top > y1 or bottom < y0:
            return
        tid = zxy_to_id(z, x, y)
        if x0 <= left and right <= x1 and y0 <= top and bottom <= y1:
            for level in range(max(z, minzoom), maxzoom + 1):
                count = 1 << (2 * (level - z))
                first = zoom_offset(level) + (tid - zoom_offset(z)) * count
                selected.append((first, first + count))
            return
        if z >= minzoom:
            selected.append((tid, tid + 1))
        for dx in (0, 1):
            for dy in (0, 1):
                visit(z + 1, 2 * x + dx, 2 * y + dy)

    visit(0, 0, 0)
    starts, ends = [], []
    for first, end in sorted(selected):
        if ends and first == ends[-1]:
            ends[-1] = end
        else:
            starts.append(first)
            ends.append(end)
    return starts, ends


def relevant_entries(ranges, maxzoom, directory):
    starts, ends = ranges
    found, leaves = [], []
    for i, (tid, off, length, run) in enumerate(directory):
        j = bisect.bisect_right(ends, tid)
        if run == 0:
            end = zoom_offset(maxzoom + 1) if i == len(directory) - 1 else directory[i + 1][0]
            if j < len(starts) and starts[j] < end:
                leaves.append((tid, off, length, run))
        else:
            # One tile payload can cover a long run, including gaps between ranges.
            while j < len(starts) and starts[j] < tid + run:
                first = max(tid, starts[j])
                found.append((first, off, length, min(tid + run, ends[j]) - first))
                j += 1
    return found, leaves


def map_recipe(pmtiles, bbox_text, maxzoom, out, *, optional=False):
    bbox = [float(v) for v in bbox_text.split(",")]
    with open(pmtiles, "rb") as f:
        h = read_header(f.read(HEADER_LEN))
        if not h["clustered"]:
            sys.exit("source archive must be clustered for extracts")
        minzoom = h["min_zoom"]
        maxzoom = min(int(maxzoom), h["max_zoom"])
        if maxzoom < minzoom:
            sys.exit(f"map starts at z{minzoom}, above the requested z{maxzoom}")
        f.seek(h["root_offset"])
        root = decode_entries(f.read(h["root_length"]), h["internal"])
        tiles = tile_ranges(bbox, minzoom, maxzoom)
        entries, leaves = relevant_entries(tiles, maxzoom, root)
        for _tid, off, length, _run in leaves:
            f.seek(h["leaf_offset"] + off)
            more, deeper = relevant_entries(tiles, maxzoom, decode_entries(f.read(length), h["internal"]))
            if deeper:
                sys.exit("leaf directories of more than one level are not supported")
            entries += more
        f.seek(h["metadata_offset"])
        metadata = f.read(h["metadata_length"])
    if not entries:
        # A sparse layer (POIs, ski pistes) can legitimately have nothing in an area.
        # Omit the download. An empty PMTiles file cannot pass pmtiles verify.
        if optional and not os.path.exists(out):
            print(f"    no {os.path.basename(pmtiles).split('.')[0]} tiles for {bbox_text}")
            return
        sys.exit(f"no map tiles for {bbox_text} through z{maxzoom}")
    entries.sort(key=lambda e: e[0])
    # An overview can extend beyond detailed coverage. Check the last
    # addressed tile, including the end of a run that spans multiple zooms.
    def zoom(tid):
        return ((3 * tid + 1).bit_length() - 1) // 2

    last_zoom = zoom(entries[-1][0] + entries[-1][3] - 1)
    if not optional and last_zoom != maxzoom:
        sys.exit(f"no map tiles for {bbox_text} at z{maxzoom} (last zoom is {last_zoom})")
    minzoom, maxzoom = zoom(entries[0][0]), last_zoom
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


def search_format(file, region=None, bbox=None):
    """Check the tables Android opens, plus the content of newly advertised indexes."""
    try:
        uri = Path(file).resolve().as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True)) as db:
            meta = dict(db.execute("SELECT k, v FROM meta"))
            # Keep in sync with RegionIndex.kt. Both formats use these columns.
            for table, columns in [("rec", "i, z"), ("doc", "b, z"), ("hn", "b, z"), ("part", "id, j"), ("pc", "id, s"),
                                   ("nw", "w, k, n, p"), ("npx", "w, k, p"), ("cw", "w, k, n, p"), ("cpx", "w, k, n, p"),
                                   ("wl", "b, z"), ("rev", "c, d, s"), ("tri", "t, p")]:
                db.execute(f"SELECT {columns} FROM {table} LIMIT 0")
            if region is not None:
                docs, block = int(meta["docs"]), int(meta["doc_block"])
                if (meta["region"] != region or json.loads(meta["bbox"]) != bbox or
                        docs <= 0 or block <= 0 or int(meta["word_block"]) <= 0):
                    return None
                # The app opens all 16-byte location records up front. Read one
                # chunk at a time even for a large region. Documents load by block.
                records = db.execute("SELECT z FROM rec ORDER BY i")
                if sum(len(zlib.decompress(z)) for z, in records) != 16 * docs:
                    return None
                blocks = (docs + block - 1) // block
                if db.execute("SELECT count(z), min(b), max(b) FROM doc").fetchone() != (blocks, 0, blocks - 1):
                    return None
            return int(meta["format"])
    except (sqlite3.Error, KeyError, TypeError, ValueError, zlib.error):
        return None


def check_search(file, region, bbox):
    if search_format(file, region, list(map(float, bbox.split(",")))) != 2:
        sys.exit(f"{region}: expected a complete format-2 search index for {bbox}, check GEOCODER_IMAGE")


def main():
    cmd, args = (sys.argv[1], sys.argv[2:]) if len(sys.argv) > 1 else ("", [])
    commands = {
        "source": (3, source),
        "routing": (3, routing),
        "store": (2, store),
        "packed": (3, packed),
        "map": (4, map_recipe),
        "layer": (4, lambda *args: map_recipe(*args, optional=True)),
        "check-search": (3, check_search),
        "write": (2, write),
        "size": (1, lambda p: print(load(p)[0]["size"])),
    }
    if cmd not in commands or len(args) != commands[cmd][0]:
        sys.exit(__doc__)
    commands[cmd][1](*args)


if __name__ == "__main__":
    main()
