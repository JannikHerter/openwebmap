# Right after the swap to the 48 countries' graph: how long do routes in the new countries take? At most 4 minutes.
#
#   python3 -I - <url> <valhalla's container> < after-swap.py      e.g. http://127.0.0.1:8002 openwebmap-valhalla-1
#
# Only asks and reads counters. 12 routes one after the other, each twice (the first time mostly reads the disk),
# then 4 others at once, twice. Before and after: Valhalla's memory and what it had to read again.
# Asks nothing more once an answer takes over 45 s or three routes failed.
import concurrent.futures, json, subprocess, sys, time, urllib.error, urllib.request

P = dict(
    lisboa=(38.7223, -9.1393), helsinki=(60.1699, 24.9384), london=(51.5074, -0.1278), roma=(41.9028, 12.4964),
    madrid=(40.4168, -3.7038), athina=(37.9838, 23.7275), edinburgh=(55.9533, -3.1883), bucuresti=(44.4268, 26.1025),
    dublin=(53.3498, -6.2603), cork=(51.8985, -8.4756), oslo=(59.9139, 10.7522), bergen=(60.3913, 5.3221),
    warszawa=(52.2297, 21.0122), krakow=(50.0647, 19.9450), bratislava=(48.1486, 17.1077), kosice=(48.7164, 21.2611),
    barcelona=(41.3874, 2.1686), malaga=(36.7213, -4.4214), beograd=(44.7866, 20.4489), prishtine=(42.6629, 21.1655),
    vilnius=(54.6872, 25.2797), palermo=(38.1157, 13.3615), tallinn=(59.4370, 24.7536), sofia=(42.6977, 23.3219),
    porto=(41.1579, -8.6291), stockholm=(59.3293, 18.0686), milano=(45.4642, 9.1900),
)  # fmt: skip
ONE = [
    ("auto", "warszawa", "krakow"), ("auto", "dublin", "cork"), ("auto", "oslo", "bergen"), ("auto", "bratislava", "kosice"),
    ("auto", "beograd", "prishtine"), ("auto", "madrid", "barcelona"), ("auto", "london", "roma"), ("auto", "edinburgh", "bucuresti"),
    ("auto", "madrid", "athina"), ("auto", "lisboa", "helsinki"), ("truck", "oslo", "roma"), ("bicycle", "malaga", "madrid"),
]  # fmt: skip
FOUR = [("auto", "palermo", "oslo"), ("auto", "tallinn", "sofia"), ("auto", "porto", "krakow"), ("auto", "stockholm", "milano")]
KEYS = ("anon", "file", "pgmajfault", "workingset_refault_file")


def ask(route):
    kind, a, b = route
    body = {
        "costing": kind,
        "locations": [{"lat": P[x][0], "lon": P[x][1]} for x in (a, b)],
        "alternates": 2,
        "directions_options": {"units": "kilometers", "language": "de-DE"},
    }
    start = time.perf_counter()
    try:
        request = urllib.request.Request(f"{sys.argv[1]}/route", json.dumps(body).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=60) as answer:
            text = f"{json.load(answer)['trip']['summary']['length']:.0f} km"
    except urllib.error.HTTPError as error:
        text = f"FAILED {error.code} {error.read()[:120]!r}"
    except OSError as error:
        text = f"FAILED {error}"
    return time.perf_counter() - start, text


def counters():
    try:
        name = subprocess.run(["docker", "inspect", "-f", "{{.Id}}", sys.argv[2]], capture_output=True, text=True, check=True).stdout.strip()
        folder = f"/sys/fs/cgroup/system.slice/docker-{name}.scope"
        with open(f"{folder}/memory.stat") as f:
            values = dict(line.split() for line in f)
        with open(f"{folder}/io.stat") as f:
            read = max([int(w[7:]) for line in f for w in line.split() if w.startswith("rbytes=")] or [0])
        with open(f"{folder}/cpu.stat") as f:
            cpu = int(f.readline().split()[1])
    except (OSError, subprocess.CalledProcessError, ValueError) as error:
        return print(f"no counters: {error}")
    print(
        f"{time.strftime('%T')} Valhalla: own memory {int(values['anon']) / 1e9:.2f} GB, cached files {int(values['file']) / 1e9:.2f} GB, "
        f"read {read / 1e9:.2f} GB, dropped and read again {int(values['workingset_refault_file']) * 4096 / 1e9:.3f} GB, "
        f"major faults {values['pgmajfault']}, CPU {cpu / 1e6:.1f} s",
        flush=True,
    )


counters()
failed, begin = 0, time.monotonic()
print(f"\n{'':<32}{'first':>8}{'again':>8}")
for route in ONE:
    if failed > 2 or time.monotonic() - begin > 180:
        sys.exit("STOPPED: three failed or 3 minutes are over")
    (first, text), (again, text2) = ask(route), ask(route)
    failed += "FAILED" in text + text2
    print(f"{' '.join(route):<32}{first:>7.2f}s{again:>7.2f}s   {text}{'' if text == text2 else '; ' + text2}", flush=True)
    if max(first, again) > 45:
        sys.exit("STOPPED: over 45 s")
print()
counters()
for label in ("first", "again"):
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        answers = list(pool.map(ask, FOUR))
    print(f"four at once, {label}: " + ", ".join(f"{a}-{b} {s:.2f}s ({t})" for (_, a, b), (s, t) in zip(FOUR, answers)), flush=True)
counters()
