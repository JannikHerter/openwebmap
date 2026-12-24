# Trial: which warm-up makes the first long drives after a start quick? As root on a runner, in the checkout:
#   warm.py <image> <cities.json> <results.json>
import concurrent.futures, json, math, os, random, re, statistics, subprocess, sys, time, urllib.error, urllib.request

sys.path.insert(0, ".github/trial")
from cached import cached, levels

IMAGE, CITIES, OUT = sys.argv[1:]
URL, FOLDER = "http://127.0.0.1:8002", "data/valhalla"
run = lambda *a, **k: subprocess.run(a, check=True, capture_output=True, text=True, **k).stdout.strip()
city = {c["name"]: c["at"] for c in json.load(open(CITIES))}
own = {
    "Edinburgh": (-3.1883, 55.9533),
    "Cork": (-8.4756, 51.8985), "Belfast": (-5.9301, 54.5973), "Bergen": (5.3221, 60.3913), "Bilbao": (-2.935, 43.263), "Sevilla": (-5.9845, 37.3891),
    "Trondheim": (10.3951, 63.4305), "Split": (16.4402, 43.5081), "Osijek": (18.6955, 45.555), "Košice": (21.2611, 48.7164), "Krakow": (19.945, 50.0647),
    "Malaga": (-4.4214, 36.7213), "Palermo": (13.3615, 38.1157), "Porto": (-8.6291, 41.1579), "Prishtina": (21.1655, 42.6629), "Turku": (22.2666, 60.4518),
}  # fmt: skip
city.update(own)
# asked for the first time after each warm-up. No warm-up route begins or ends in one of these cities
TEST = [
    ("Lisboa", "Helsinki"), ("London", "Roma"), ("Edinburgh", "București"), ("Dublin", "Warszawa"), ("Madrid", "Athina"), ("Oslo", "Palermo"),
    ("Stockholm", "Milano"), ("Porto", "Krakow"), ("Tallinn", "Sofia"), ("Malaga", "Vilnius"), ("Bergen", "Beograd"), ("Barcelona", "Košice"),
    ("Cork", "Belfast"), ("Bilbao", "Sevilla"), ("Turku", "Trondheim"), ("Split", "Prishtina"),
]  # fmt: skip
near = lambda a, b: math.hypot((a[0] - b[0]) * math.cos(math.radians((a[1] + b[1]) / 2)), a[1] - b[1]) * 111.2
used = [city[n] for pair in TEST for n in pair]
rest = sorted(n for n in city if min(near(city[n], u) for u in used) > 60)
pick = random.Random(48)
WARM = []
while len(WARM) < 60:
    a, b = pick.sample(rest, 2)
    if 700 < near(city[a], city[b]) < 3000:
        WARM.append((a, b))


def ask(pair):
    (alon, alat), (blon, blat) = city[pair[0]], city[pair[1]]
    body = {"costing": "auto", "alternates": 2, "locations": [{"lat": alat, "lon": alon}, {"lat": blat, "lon": blon}]}
    start = time.perf_counter()
    try:
        with urllib.request.urlopen(urllib.request.Request(f"{URL}/route", json.dumps(body).encode()), timeout=200) as r:
            ok = "trip" in json.load(r)
    except urllib.error.HTTPError as e:
        ok = f"{e.code} {e.read()[:80]!r}"
    return time.perf_counter() - start, ok


disk = re.sub(r"p?\d+$", "", os.path.basename(run("findmnt", "-no", "SOURCE", "/")))
if not os.path.exists(f"/sys/block/{disk}"):
    disk = os.path.basename(run("lsblk", "-no", "PKNAME", run("findmnt", "-no", "SOURCE", "/")).split()[0])
number = open(f"/sys/block/{disk}/dev").read().strip()


def disk_reads():
    s = open(f"/sys/block/{disk}/stat").read().split()
    return int(s[0]), int(s[2]) * 512  # reads, bytes


def scope():
    return f"/sys/fs/cgroup/system.slice/docker-{run('docker', 'inspect', '-f', '{{.Id}}', 'v48')}.scope"


def cpu():
    return int(open(f"{scope()}/cpu.stat").readline().split()[1]) / 1e6


def limit(reads):
    with open(f"{scope()}/io.max", "w") as f:
        f.write(f"{number} riops={reads}")


def fresh():
    subprocess.run(["docker", "rm", "-f", "v48"], capture_output=True)
    run("sync")
    open("/proc/sys/vm/drop_caches", "w").write("3")
    run("docker", "run", "-d", "--name", "v48", "--memory", "9.5g", "--memory-swap", "9.5g", "--user", f"{os.stat(FOLDER).st_uid}:{os.stat(FOLDER).st_gid}",
        "-p", "127.0.0.1:8002:8002", "-v", f"{os.getcwd()}/{FOLDER}:/custom_files", "-e", "use_tiles_ignore_pbf=True", "-e", "build_admins=True",
        "-e", "build_time_zones=True", "-e", "build_elevation=False", "-e", "use_default_speeds_config=False", "-e", "traffic_name=traffic",
        "-e", "server_threads=6", IMAGE)  # fmt: skip
    run("scripts/dev/wait-http.sh", f"{URL}/status", "--timeout", "300")


def in_memory():
    print(run(sys.executable, "-I", ".github/trial/cached.py", FOLDER))


def where():
    """Which parts of the cars' bounds are in memory: 40 slices, in percent."""
    path = f"{FOLDER}/lower-bounds/road.bounds"
    fd, size = os.open(path, os.O_RDONLY), os.stat(path).st_size
    step = size // 40 // 4096 * 4096
    print("road.bounds in 40 slices, % in memory:", *(round(100 * cached(fd, i * step, step) / step) for i in range(40)))


results = {"disk": disk, "warm": WARM, "test": TEST, "variants": {}}


def variant(name, warm, slow=False):
    fresh()
    print(f"\n=== {name}", flush=True)
    before, start = disk_reads(), time.perf_counter()
    if slow:
        limit(4600)
    warm()
    took, after = time.perf_counter() - start, disk_reads()
    print(f"warm-up: {took:.1f} s, {after[0] - before[0]} reads, {(after[1] - before[1]) / 1e9:.2f} GB")
    in_memory()
    if slow:
        limit(1200)
    rows = []
    for pair in TEST:
        r0, c0 = disk_reads(), cpu()
        seconds, ok = ask(pair)
        r1, c1 = disk_reads(), cpu()
        rows.append(dict(route="–".join(pair), first=seconds, ok=ok, reads=r1[0] - r0[0], bytes=r1[1] - r0[1], cpu=c1 - c0))
    if slow:
        limit("max")
    for row, pair in zip(rows, TEST):
        row["again"] = ask(pair)[0]
        print(f"{row['route']:<24}{row['first']:>7.2f} s  again {row['again']:>5.2f}  CPU {row['cpu']:>5.2f}  {row['reads']:>6} reads {row['bytes'] / 1e6:>7.0f} MB  {'' if row['ok'] is True else row['ok']}")
    f = sorted(r["first"] for r in rows)
    print(f"first: median {statistics.median(f):.2f}, slowest {f[-1]:.2f} s; reads: median {statistics.median(r['reads'] for r in rows):.0f}, most {max(r['reads'] for r in rows)}", flush=True)
    results["variants"][name] = dict(warm=took, warm_reads=after[0] - before[0], warm_bytes=after[1] - before[1], rows=rows)
    json.dump(results, open(OUT, "w"))


def warm_up(*what):
    return lambda: print(run(".github/trial/warm-up.sh", "v48", *what))


def routes(n):
    def go():
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            answers = list(pool.map(ask, WARM[:n]))
        print(f"{n} routes, {sum(ok is not True for _, ok in answers)} without an answer; slowest {max(s for s, _ in answers):.1f} s")
        where()
    return go


variant("nothing", lambda: None)
variant("one route", warm_up("route"))
variant("levels 0 and 1", warm_up("levels"))
variant("levels 0 and 1, one route", warm_up("levels", "route"))
variant("levels 0 and 1, cars' bounds, one route", warm_up("levels", "road", "route"))
variant("30 routes", routes(30))
variant("60 routes", routes(60))
variant("slow disk: nothing", lambda: None, slow=True)
variant("slow disk: levels 0 and 1, one route", warm_up("levels", "route"), slow=True)
variant("slow disk: levels 0 and 1, cars' bounds, one route", warm_up("levels", "road", "route"), slow=True)
variant("slow disk: 60 routes", routes(60), slow=True)
subprocess.run(["docker", "rm", "-f", "v48"], capture_output=True)
