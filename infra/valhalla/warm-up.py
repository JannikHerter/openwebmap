#!/usr/bin/env python3
"""Reads what every long route needs, once, right after the container starts (start.sh runs it in the
background; docs/hosting.md#after-a-start-of-valhalla).

With nothing in memory yet, the first long drives wait for thousands of small reads. Large ones,
several at once, get the same from the disk in seconds:

- each tile's first page: the first route that uses a file of lower bounds compares it with every
  tile of the graph (LowerBoundsFile::Open)
- the arcs in the lower bounds for cars: a long drive looks at thousands of them, and
  the important ones are spread over the whole file
- the graph's motorways (level 0). The other levels and the bounds for
  bikes and trucks are too large, and one
  route needs only a small part of them.

What it reads are pages of files, in this container's memory limit like those Valhalla reads
itself. It stops at a share of that limit, so that a small one isn't filled with them. Whatever goes
wrong is a line in the log: Valhalla doesn't need any of this.
"""

import concurrent.futures
import mmap
import os
import struct
import sys
import tarfile
import time

SHARE = 0.4  # of the container's memory limit, at most
READERS = 4
BLOCK = 1 << 20
# lower_bounds_format.h: the file's header (magic, tiles, nodes, edges, vertices, arcs, …), in a packed
# file the bytes of its packed nodes and arcs, then its parts
BOUNDS = struct.Struct("<8Q")
PACKED, SIZES, GROUP = int.from_bytes(b"WBOUNDS3", "little"), struct.Struct("<2Q"), 64


def limit():
    for path in ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"):
        try:
            with open(path) as f:
                return int(f.read())
        except (OSError, ValueError):  # ("max": none)
            pass
    return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")


def tiles(fd):
    """The archive's index, its first file: where each tile lies, its id and size."""
    head = tarfile.TarInfo.frombuf(os.pread(fd, 512, 0), "utf-8", "replace")
    if head.name != "index.bin":
        raise ValueError("no index at the start of the archive")
    return list(struct.iter_unpack("<QLL", os.pread(fd, head.size, 512)))


class Reader:
    def __init__(self, budget):
        self.left, self.read, self.full = budget, 0, False
        self.pool = concurrent.futures.ThreadPoolExecutor(READERS)

    def take(self, fd, places):
        """Reads (offset, size) places at once, as far as the budget goes."""
        fits = []
        for offset, size in places:
            if size > self.left:
                self.full = True
                break
            self.left -= size
            fits.append((offset, size))
        self.read += sum(self.pool.map(lambda place: len(os.pread(fd, place[1], place[0])), fits))


def blocks(fd, start, end):
    # (one by one, and not past the end: a damaged file can name any place)
    end = min(end, os.fstat(fd).st_size)
    return ((at, min(BLOCK, end - at)) for at in range(start, end, BLOCK))


def bounds_parts(fd):
    """Where a file of lower bounds has its list of tiles, and its vertices' arcs."""
    magic, count, nodes, _, vertices, arcs, _, _ = BOUNDS.unpack(os.pread(fd, BOUNDS.size, 0))
    if magic != PACKED:
        tiles_end = BOUNDS.size + count * 48
        first_arcs = tiles_end + nodes * 4
        return tiles_end, first_arcs, first_arcs + (vertices + 1) * 4 + arcs * 12
    node_bytes, arc_bytes = SIZES.unpack(os.pread(fd, SIZES.size, BOUNDS.size))
    tiles_end = BOUNDS.size + SIZES.size + count * 48
    # (each part: where its groups start, then the groups)
    arcs_start = tiles_end + (-(-nodes // GROUP) + 1) * 8 + node_bytes
    return tiles_end, arcs_start, arcs_start + (-(-vertices // GROUP) + 1) * 8 + arc_bytes


def warm(folder, reader):
    graph = os.open(f"{folder}/valhalla_tiles.tar", os.O_RDONLY)
    # (only the page asked for, without the ones after it)
    os.posix_fadvise(graph, 0, 0, os.POSIX_FADV_RANDOM)
    index = tiles(graph)
    page = mmap.PAGESIZE
    reader.take(graph, [(offset // page * page, page) for offset, _, _ in index])
    bounds, files = f"{folder}/lower-bounds", {}
    for name in sorted(os.listdir(bounds)) if os.path.isdir(bounds) else []:
        if name.endswith(".bounds"):
            files[name] = os.open(f"{bounds}/{name}", os.O_RDONLY)
            reader.take(files[name], blocks(files[name], 0, bounds_parts(files[name])[0]))
    if "road.bounds" in files:
        reader.take(files["road.bounds"], blocks(files["road.bounds"], *bounds_parts(files["road.bounds"])[1:]))
    os.posix_fadvise(graph, 0, 0, os.POSIX_FADV_NORMAL)
    motorways = [(offset, offset + size) for offset, tile, size in index if tile & 7 == 0]
    if motorways:
        reader.take(graph, blocks(graph, min(motorways)[0], max(end for _, end in motorways)))


def main():
    folder = sys.argv[1] if len(sys.argv) > 1 else "/custom_files"
    started = time.monotonic()
    reader = Reader(int(limit() * SHARE))
    try:
        warm(folder, reader)
        problem = ", all it may" if reader.full else ""
    except (OSError, ValueError, struct.error, tarfile.TarError) as error:
        problem = f", then stopped: {error}"
    print(f"Warm-up: {reader.read / 1e6:.0f} MB read in {time.monotonic() - started:.1f} s{problem}", flush=True)


if __name__ == "__main__":
    main()
