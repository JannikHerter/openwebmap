"""Which files are in the file cache, by folder (cachestat(2), reads nothing from the disk).
ssh owm@<server> python3 -I - < cached-files.py      (from ~/openwebmap)"""
import collections, ctypes, os, sys, time

libc = ctypes.CDLL(None, use_errno=True)
t0, inodes, sums, single, bad = time.time(), set(), collections.Counter(), [], 0
root = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/openwebmap/data")
for folder, _, files in os.walk(root):
    for name in files:
        path = os.path.join(folder, name)
        try:
            st = os.lstat(path)
            if (st.st_mode & 0o170000) != 0o100000 or not st.st_size or (st.st_dev, st.st_ino) in inodes:
                continue
            inodes.add((st.st_dev, st.st_ino))  # (hard links once)
            fd = os.open(path, os.O_RDONLY)
        except OSError:
            bad += 1
            continue
        span, out = (ctypes.c_uint64 * 2)(0, 0), (ctypes.c_uint64 * 5)()
        failed = libc.syscall(451, fd, span, out, 0)
        os.close(fd)
        if failed:
            bad += 1
            continue
        mb = out[0] * 4096 / 1048576
        if mb:
            short = os.path.relpath(path, root)
            sums["/".join(short.split("/")[:2])] += mb
            single.append((mb, short, st.st_size / 1048576))
print(f"{time.strftime('%F %T')}: {sum(sums.values()):.0f} MB of {len(inodes)} files cached, {bad} not readable, {time.time() - t0:.1f} s")
for k, v in sums.most_common(25):
    print(f"{v:8.0f} MB  {k}")
print("largest files:")
for mb, short, size in sorted(single, reverse=True)[:22]:
    print(f"{mb:8.0f} of {size:7.0f} MB  {short}")
