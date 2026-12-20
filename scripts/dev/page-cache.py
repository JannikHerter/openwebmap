#!/usr/bin/env python3
"""How much of each data file is in the page cache right now (mincore(2), read-only).

Shows what the running services actually touch, as opposed to what is on disk: after a
few days of real use, the resident part of the routing tiles, search index and timetable is
an upper bound of their working set (nothing is evicted while memory is free).

    python3 -I scripts/dev/page-cache.py data/valhalla/valhalla_tiles.tar data/geocoder/index ...

A `.tar` of Valhalla tiles is broken down by hierarchy level (0 motorways, 1 arterials,
2 local roads). Directories are summed. Needs only python3 (the serve host has it);
run it as the user that owns the files. docs/research/2026-12-server-limits.md.
"""

import collections
import ctypes
import mmap
import os
import sys
import tarfile

libc = ctypes.CDLL(None, use_errno=True)
libc.mmap.restype = ctypes.c_void_p
libc.mmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_long]
libc.munmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
libc.mincore.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.POINTER(ctypes.c_ubyte)]
PAGE = os.sysconf("SC_PAGE_SIZE")


def resident_pages(path: str) -> bytes:
    """One byte per page of the file, bit 0 set when the page is in the page cache."""
    size = os.path.getsize(path)
    if size == 0:
        return b""
    fd = os.open(path, os.O_RDONLY)
    try:
        addr = libc.mmap(None, size, mmap.PROT_READ, mmap.MAP_SHARED, fd, 0)
        if addr is None or addr == ctypes.c_void_p(-1).value:
            raise OSError(ctypes.get_errno(), f"mmap {path}")
        try:
            vec = (ctypes.c_ubyte * ((size + PAGE - 1) // PAGE))()
            if libc.mincore(addr, size, vec) != 0:
                raise OSError(ctypes.get_errno(), f"mincore {path}")
            return bytes(vec)
        finally:
            libc.munmap(addr, size)
    finally:
        os.close(fd)


def gib(pages: int) -> str:
    return f"{pages * PAGE / 2**30:.2f} GiB"


def line(name: str, resident: int, total: int) -> str:
    share = 100 * resident / total if total else 0
    return f"{name}: {gib(resident)} of {gib(total)} resident ({share:.0f} %)"


def files_under(path: str):
    if not os.path.isdir(path):
        yield path
        return
    for root, _, files in os.walk(path):
        for f in files:
            p = os.path.join(root, f)
            if os.path.isfile(p) and not os.path.islink(p):
                yield p


def valhalla_tar(path: str) -> None:
    pages = resident_pages(path)
    resident: collections.Counter[str] = collections.Counter()
    total: collections.Counter[str] = collections.Counter()
    with tarfile.open(path) as tar:
        for member in tar:
            if not member.isfile():
                continue
            level = member.name.split("/")[0] if "/" in member.name else "other"
            first = member.offset_data // PAGE
            end = (member.offset_data + member.size + PAGE - 1) // PAGE
            total[level] += end - first
            resident[level] += sum(b & 1 for b in pages[first:end])
    print(line(path, sum(b & 1 for b in pages), len(pages)))
    for level in sorted(total):
        print("  " + line(f"level {level}", resident[level], total[level]))


def main() -> None:
    if len(sys.argv) < 2:
        print(__doc__.strip(), file=sys.stderr)
        sys.exit(2)
    for path in sys.argv[1:]:
        if path.endswith(".tar") and tarfile.is_tarfile(path) and "valhalla" in os.path.basename(path):
            valhalla_tar(path)
            continue
        resident = total = 0
        for f in files_under(path):
            pages = resident_pages(f)
            resident += sum(b & 1 for b in pages)
            total += len(pages)
        print(line(path, resident, total))


if __name__ == "__main__":
    main()
