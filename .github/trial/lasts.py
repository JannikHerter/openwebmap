# Trial: how long do first long routes take on the running stack, and what do they read? As root: lasts.py <container>
import json, os, re, subprocess, sys, time, urllib.request

CITY = dict(
    lisboa=(38.7223, -9.1393), helsinki=(60.1699, 24.9384), london=(51.5074, -0.1278), roma=(41.9028, 12.4964), madrid=(40.4168, -3.7038),
    athina=(37.9838, 23.7275), edinburgh=(55.9533, -3.1883), bucuresti=(44.4268, 26.1025), dublin=(53.3498, -6.2603), warszawa=(52.2297, 21.0122),
    tallinn=(59.4370, 24.7536), sofia=(42.6977, 23.3219), porto=(41.1579, -8.6291), krakow=(50.0647, 19.9450), oslo=(59.9139, 10.7522),
    palermo=(38.1157, 13.3615), stockholm=(59.3293, 18.0686), milano=(45.4642, 9.1900), konstanz=(47.6603, 9.1732), maastricht=(50.8514, 5.6909),
    malaga=(36.7213, -4.4214), vilnius=(54.6872, 25.2797), stuttgart=(48.7758, 9.1829), koeln=(50.9375, 6.9603),
)  # fmt: skip
ROUTES = [
    ("auto", "lisboa", "helsinki"), ("auto", "london", "roma"), ("auto", "edinburgh", "bucuresti"), ("auto", "dublin", "warszawa"),
    ("auto", "madrid", "athina"), ("auto", "oslo", "palermo"), ("auto", "stockholm", "milano"), ("auto", "porto", "krakow"),
    ("auto", "tallinn", "sofia"), ("truck", "malaga", "vilnius"), ("truck", "roma", "oslo"), ("bicycle", "stuttgart", "koeln"),
]  # fmt: skip
if "twelve" in sys.argv:
    CITY.update(
        brest=(48.3904, -4.4861), kobenhavn=(55.676, 12.568), amsterdam=(52.373, 4.9), nice=(43.7102, 7.262), marseille=(43.297, 5.37),
        aarhus=(56.163, 10.204), bordeaux=(44.838, -0.579), praha=(50.076, 14.438), hamburg=(53.5511, 9.9937), ljubljana=(46.051, 14.506),
        lille=(50.629, 3.057), graz=(47.071, 15.439), toulouse=(43.605, 1.444), berlin=(52.52, 13.405), brno=(49.195, 16.607), nantes=(47.218, -1.554),
        lyon=(45.764, 4.836),
    )  # fmt: skip
    ROUTES = [
        ("auto", "brest", "kobenhavn"), ("auto", "amsterdam", "nice"), ("auto", "marseille", "aarhus"), ("auto", "bordeaux", "praha"),
        ("auto", "hamburg", "ljubljana"), ("auto", "lille", "graz"), ("auto", "toulouse", "berlin"), ("truck", "brno", "nantes"),
        ("truck", "lyon", "hamburg"), ("bicycle", "konstanz", "maastricht"),
    ]  # fmt: skip
if "tr" in sys.argv:
    CITY.update(istanbul=(41.0082, 28.9784), ankara=(39.9334, 32.8597), izmir=(38.4237, 27.1428), van=(38.5012, 43.3730), berlin=(52.52, 13.405))
    ROUTES += [
        ("auto", "istanbul", "ankara"), ("auto", "sofia", "istanbul"), ("auto", "berlin", "istanbul"), ("auto", "izmir", "van"),
        ("auto", "lisboa", "van"), ("truck", "stuttgart", "istanbul"), ("bicycle", "istanbul", "ankara"),
    ]  # fmt: skip
box = sys.argv[1]
number = subprocess.run(["docker", "inspect", "-f", "{{.Id}}", box], capture_output=True, text=True, check=True).stdout.strip()
scope = f"/sys/fs/cgroup/system.slice/docker-{number}.scope"


def state():
    """Reads and bytes of each disk, and Valhalla's CPU seconds."""
    disks = {}
    for name in os.listdir("/sys/block"):
        v = open(f"/sys/block/{name}/stat").read().split()
        disks[name] = (int(v[0]), int(v[2]) * 512)
    return disks, int(open(f"{scope}/cpu.stat").readline().split()[1]) / 1e6


def between(a, b):  # (a read is counted again for the devices on top of the disk: the largest)
    return max(((b[n][0] - a[n][0], b[n][1] - a[n][1]) for n in b if n in a), key=lambda x: x[1])


def ask(kind, a, b):
    body = {"costing": kind, "alternates": 2, "locations": [{"lat": CITY[x][0], "lon": CITY[x][1]} for x in (a, b)]}
    start = time.perf_counter()
    try:
        with urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8002/route", json.dumps(body).encode()), timeout=120) as r:
            text = f"{json.load(r)['trip']['summary']['length']:.0f} km"
    except OSError as error:
        text = f"FAILED {error}"
    return time.perf_counter() - start, text


print(f"{'':<30}{'first':>7}{'again':>7}   CPU  reads    MB  server's disk")
for route in ROUTES:
    d0, c0 = state()
    first, text = ask(*route)
    d1, c1 = state()
    again, _ = ask(*route)
    reads, size = between(d0, d1)
    disk_s = reads * 0.26e-3 + size / 1024 * 4.5e-6
    print(f"{' '.join(route):<30}{first:>6.2f}s{again:>6.2f}s{c1 - c0:>6.2f}{reads:>7}{size / 1e6:>6.0f}{disk_s:>7.1f} s  {text}", flush=True)
