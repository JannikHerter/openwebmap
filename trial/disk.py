"""disk.py FILE: how fast this machine's disk is, past the file cache (another disk gives other times wherever pages are read again)."""
import mmap, os, random, sys, time
f = os.open(sys.argv[1], os.O_RDONLY | os.O_DIRECT); n = os.fstat(f).st_size; random.seed(1)
for size, count in ((4096, 2000), (131072, 1000)):
    b = mmap.mmap(-1, size); t = []
    for _ in range(count):
        o = random.randrange(n // size) * size; a = time.perf_counter(); os.preadv(f, [b], o); t.append((time.perf_counter() - a) * 1000)
    t.sort(); print(f"disk: random reads of {size // 1024} KiB: p50 {t[count // 2]:.2f} p95 {t[int(count * .95)]:.2f} ms, {size * count / sum(t) / 1048.576:.0f} MiB/s one at a time")
