#!/usr/bin/env python3
"""Reads what every long route needs, once, right after the container starts (start.sh runs it in the
background; docs/hosting.md#after-a-start-of-valhalla).

With nothing in memory yet, the first long drives wait for thousands of small reads one after
another. The disk answers many at once, so this does the same work in seconds:

- each tile's first page: the first route that uses a file of lower bounds compares it with every
  tile of the graph (LowerBoundsFile::Open)
- the graph's upper levels (motorways, then main roads), which lie at the start of the archive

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

SHARE = 0.25  # of the container's memory limit, at most
READERS = 8
BLOCK = 1 << 20
# lower_bounds.h: 8 numbers in the header, the second is how many tiles follow, 48 bytes each
BOUNDS_HEADER, BOUNDS_TILE = struct.Struct("<8Q"), 48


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
        self.read += sum(self.pool.map(lambda place: len(os.pread(fd, place[1], place[0])), fits, chunksize=16))


def blocks(start, end):
    return [(at, min(BLOCK, end - at)) for at in range(start, end, BLOCK)]


def warm(folder, reader):
    graph = os.open(f"{folder}/valhalla_tiles.tar", os.O_RDONLY)
    # (only the page asked for, without the ones after it)
    os.posix_fadvise(graph, 0, 0, os.POSIX_FADV_RANDOM)
    index = tiles(graph)
    page = mmap.PAGESIZE
    reader.take(graph, [(offset // page * page, page) for offset, _, _ in index])
    bounds = f"{folder}/lower-bounds"
    for name in sorted(os.listdir(bounds)) if os.path.isdir(bounds) else []:
        if name.endswith(".bounds"):
            file = os.open(f"{bounds}/{name}", os.O_RDONLY)
            count = BOUNDS_HEADER.unpack(os.pread(file, BOUNDS_HEADER.size, 0))[1]
            reader.take(file, blocks(0, BOUNDS_HEADER.size + count * BOUNDS_TILE))
            os.close(file)
    os.posix_fadvise(graph, 0, 0, os.POSIX_FADV_NORMAL)
    for level in (0, 1):
        places = [(offset, offset + size) for offset, tile, size in index if tile & 7 == level]
        if places:
            reader.take(graph, blocks(min(places)[0], max(end for _, end in places)))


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
