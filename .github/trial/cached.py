# How much of a graph is in the file cache, by level, and of its lower bounds. As root: cached.py <data/valhalla>
import ctypes, glob, os, struct, sys, tarfile

libc = ctypes.CDLL(None, use_errno=True)


def cached(fd, start, length):
    span, out = (ctypes.c_uint64 * 2)(start, length), (ctypes.c_uint64 * 5)()
    if libc.syscall(451, fd, span, out, 0):  # cachestat
        raise OSError(ctypes.get_errno(), "cachestat")
    return out[0] * 4096


def levels(path):
    """[start, end) of each level's tiles: they lie one level after the other."""
    with open(path, "rb") as f:
        head = tarfile.TarInfo.frombuf(f.read(512), "utf-8", "replace")
        assert head.name == "index.bin", head.name
        spans = {}
        for start, tile, size in struct.iter_unpack("<QLL", f.read(head.size)):
            a, b = spans.get(tile & 7, (1 << 62, 0))
            spans[tile & 7] = (min(a, start), max(b, start + size))
    return dict(sorted(spans.items()))


if __name__ == "__main__":
    folder, total = sys.argv[1], 0
    graph = f"{folder}/valhalla_tiles.tar"
    fd, line = os.open(graph, os.O_RDONLY), []
    for level, (a, b) in levels(graph).items():
        n = cached(fd, a, b - a)
        total += n
        line.append(f"level {level} {n / 1e9:.2f} of {(b - a) / 1e9:.2f}")
    for path in sorted(glob.glob(f"{folder}/lower-bounds/*.bounds")):
        fd = os.open(path, os.O_RDONLY)
        n, size = cached(fd, 0, 0), os.stat(path).st_size
        total += n
        line.append(f"{os.path.basename(path)[:-7]} bounds {n / 1e9:.2f} of {size / 1e9:.2f}")
    print(f"in the file cache, GB: {', '.join(line)}; together {total / 1e9:.2f}", flush=True)
