# Trial: how long do first long routes take on the running stack, and what do they read? As root: lasts.py <container>
import json, os, re, subprocess, sys, time, urllib.request

CITY = dict(
    lisboa=(38.7223, -9.1393), helsinki=(60.1699, 24.9384), london=(51.5074, -0.1278), roma=(41.9028, 12.4964), madrid=(40.4168, -3.7038),
    athina=(37.9838, 23.7275), edinburgh=(55.9533, -3.1883), bucuresti=(44.4268, 26.1025), dublin=(53.3498, -6.2603), warszawa=(52.2297, 21.0122),
    tallinn=(59.4370, 24.7536), sofia=(42.6977, 23.3219), porto=(41.1579, -8.6291), krakow=(50.0647, 19.9450), oslo=(59.9139, 10.7522),
    palermo=(38.1157, 13.3615), stockholm=(59.3293, 18.0686), milano=(45.4642, 9.1900), konstanz=(47.6603, 9.1732), maastricht=(50.8514, 5.6909),
    malaga=(36.7213, -4.4214), vilnius=(54.6872, 25.2797),
)  # fmt: skip
ROUTES = [
    ("auto", "lisboa", "helsinki"), ("auto", "london", "roma"), ("auto", "edinburgh", "bucuresti"), ("auto", "dublin", "warszawa"),
    ("auto", "madrid", "athina"), ("auto", "oslo", "palermo"), ("auto", "stockholm", "milano"), ("auto", "porto", "krakow"),
    ("auto", "tallinn", "sofia"), ("truck", "malaga", "vilnius"), ("truck", "roma", "oslo"), ("bicycle", "konstanz", "maastricht"),
]  # fmt: skip
box = sys.argv[1]
number = subprocess.run(["docker", "inspect", "-f", "{{.Id}}", box], capture_output=True, text=True, check=True).stdout.strip()
scope = f"/sys/fs/cgroup/system.slice/docker-{number}.scope"
source = subprocess.run(["findmnt", "-no", "SOURCE", "/"], capture_output=True, text=True).stdout.strip()
disk = subprocess.run(["lsblk", "-no", "PKNAME", source], capture_output=True, text=True).stdout.split()
disk = os.path.basename(disk[0] if disk else re.sub(r"p?\d+$", "", source))


def state():
    s = open(f"/sys/block/{disk}/stat").read().split()
    return int(s[0]), int(s[2]) * 512, int(open(f"{scope}/cpu.stat").readline().split()[1]) / 1e6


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
    r0, b0, c0 = state()
    first, text = ask(*route)
    r1, b1, c1 = state()
    again, _ = ask(*route)
    disk_s = (r1 - r0) * 0.26e-3 + (b1 - b0) / 1024 * 4.5e-6
    print(f"{' '.join(route):<30}{first:>6.2f}s{again:>6.2f}s{c1 - c0:>6.2f}{r1 - r0:>7}{(b1 - b0) / 1e6:>6.0f}{disk_s:>7.1f} s  {text}", flush=True)
