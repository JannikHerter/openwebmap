# How fast does this machine's disk read the routing graph, past the file cache? About 45 s and at most 1 GB.
#
#   python3 -I - <file> <url> < disk-read.py      url: a short request to Valhalla, asked all the time
#
# - Only reads: O_RDONLY, O_DIRECT (nothing goes into or out of the file cache), O_NOATIME. Writes no file.
# - Every step has its own cap on reads and on seconds. One reader comes before four.
# - Asks <url> five times first and then four times a second, also while it reads. An answer that takes over
#   4 times and over 100 ms more than before, or that fails, stops all readers at once (exit 3).
# - Fresh random places in both rounds. The last step reads places of the first one once more: if that is
#   much faster, a cache in front of the disk (the host's) answered, and the first numbers may be too good as well.
import mmap, multiprocessing, os, random, stat, statistics, sys, time, urllib.request

MAX_BYTES = 1_000_000_000
SECONDS = 5  # per step
# block size, readers, reads of all readers together. 128 KiB is what the kernel reads around a missing page.
ROUND = [(131072, 1, 1000), (4096, 1, 2000), (131072, 4, 2000), (4096, 4, 8000)]
AGAIN = 500


def ask(url):
    start = time.perf_counter()
    with urllib.request.urlopen(url, timeout=2) as answer:
        answer.read()
    return time.perf_counter() - start


def reader(path, size, places, stop, pipe):
    os.nice(19)
    fd = os.open(path, os.O_RDONLY | os.O_DIRECT | os.O_NOATIME)
    buffer = mmap.mmap(-1, size)  # (O_DIRECT needs memory that begins at a page)
    times, end = [], time.monotonic() + SECONDS
    for place in places:
        if stop.is_set() or time.monotonic() > end:
            break
        start = time.perf_counter()
        if os.preadv(fd, [buffer], place) != size:
            raise OSError("short read")
        times.append(time.perf_counter() - start)
    pipe.send(times)


class Slow(Exception):
    pass


def step(name, path, size, readers, places, url, limit):
    fork = multiprocessing.get_context("fork")
    stop, running, asked, trouble = fork.Event(), [], [], None
    start = time.perf_counter()
    for i in range(readers):
        ours, theirs = fork.Pipe(duplex=False)
        process = fork.Process(target=reader, args=(path, size, places[i::readers], stop, theirs), daemon=True)
        process.start()
        theirs.close()
        running.append((process, ours))
    while any(p.is_alive() and not pipe.poll() for p, pipe in running):
        try:
            asked.append(ask(url))
            if asked[-1] > limit:
                trouble = f"an answer took {asked[-1] * 1000:.0f} ms"
        except OSError as error:
            trouble = f"no answer: {error}"
        if trouble:
            stop.set()
            break
        time.sleep(0.25)
    results = []
    for process, pipe in running:
        try:
            results.append(pipe.recv())
        except EOFError:
            trouble = trouble or "a reader failed"
        process.join()
    took = time.perf_counter() - start
    times = sorted(t * 1000 for r in results for t in r)
    if times:
        # (the readers' own time: the loop above looks only four times a second)
        busy = max(sum(r) for r in results)
        at = lambda share: times[min(len(times) - 1, int(len(times) * share))]
        print(
            f"{name:<26}{len(times):>6}{len(times) / busy:>9.0f}{len(times) * size / busy / 1e6:>8.0f}"
            f"{at(0.5):>9.2f}{at(0.95):>8.2f}{at(0.99):>8.2f}{times[-1]:>8.1f}"
            f"{statistics.median(asked or [0]) * 1000:>9.0f}{max(asked or [0]) * 1000:>6.0f}   {took:.1f} s",
            flush=True,
        )
    if trouble:
        raise Slow(trouble)


def main():
    if len(sys.argv) != 3:
        sys.exit("usage: python3 -I - <file> <url> < disk-read.py")
    path, url = sys.argv[1:]
    about = os.stat(path)
    if not stat.S_ISREG(about.st_mode) or os.path.basename(os.path.realpath(path)) != "valhalla_tiles.tar":
        sys.exit("only for a graph's valhalla_tiles.tar (traffic.tar is written to all the time)")
    if about.st_size < 4 * MAX_BYTES:
        sys.exit("the file is too small for fresh places")
    planned = 2 * sum(size * reads for size, _, reads in ROUND) + AGAIN * ROUND[0][0]
    assert planned <= MAX_BYTES, planned
    before = [ask(url) for _ in range(5)][1:]
    usual = statistics.median(before)
    limit = usual + max(0.1, 3 * usual)
    print(f"{path}: {about.st_size / 1e9:.1f} GB, at most {planned / 1e9:.2f} GB of it read; load {os.getloadavg()[0]:.2f}")
    print(f"asked before: {usual * 1000:.0f} ms; stops when an answer takes over {limit * 1000:.0f} ms\n")
    print(f"{'':<26}{'reads':>6}{'a second':>9}{'MB/s':>8}{'p50 ms':>9}{'p95':>8}{'p99':>8}{'max':>8}{'asked ms':>9}{'max':>6}   took")
    # (never the same place twice, in either round)
    blocks = about.st_size // ROUND[0][0]
    fresh = iter(random.SystemRandom().sample(range(blocks), 2 * sum(reads for _, _, reads in ROUND)))
    first = None
    for number in (1, 2):
        for size, readers, reads in ROUND:
            places = [next(fresh) * ROUND[0][0] for _ in range(reads)]
            first = first or places
            step(f"{number}: {size // 1024} KiB, {readers} at a time", path, size, readers, places, url, limit)
            time.sleep(1)
    step("the first places again", path, ROUND[0][0], 1, first[:AGAIN], url, limit)
    print(f"\nasked after: {statistics.median(ask(url) for _ in range(5)) * 1000:.0f} ms; load {os.getloadavg()[0]:.2f}")


try:
    main()
except Slow as why:
    print(f"\nSTOPPED: {why}")
    sys.exit(3)
