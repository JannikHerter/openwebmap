# the 83 searches round after round, 0.1 s apart, one line each: time, ms. `sum` reads them per phase
import sys, time, urllib.request
if sys.argv[1] == "ask":
    paths = [l.rstrip("\n").split("\t")[1].removeprefix("/api/search") for l in open(sys.argv[2], encoding="utf-8")]
    with open(sys.argv[3], "a", buffering=1) as out:
        while True:
            for p in paths:
                t = time.time()
                try:
                    urllib.request.urlopen("http://127.0.0.1:2322" + p, timeout=60).read()
                    out.write(f"{t:.2f} {(time.time() - t) * 1000:.1f}\n")
                except OSError as e:
                    out.write(f"{t:.2f} 60000 {e}\n")
                time.sleep(0.1)
rows = [tuple(map(float, l.split()[:2])) for l in open(sys.argv[2])]
phases = [l.split() for l in open(sys.argv[3])]
print("| Step | Seconds | Searches | Middle | 95 % | 99 % | Worst |\n|---|---|---|---|---|---|---|")
for (name, start), (_, end) in zip(phases, phases[1:]):
    v = sorted(ms for t, ms in rows if float(start) <= t < float(end))
    if v:
        at = lambda q: v[min(len(v) - 1, int(len(v) * q))]
        print(f"| {name} | {float(end) - float(start):.0f} | {len(v)} | {at(.5):.0f} ms | {at(.95):.0f} ms | {at(.99):.0f} ms | {v[-1]:.0f} ms |")
