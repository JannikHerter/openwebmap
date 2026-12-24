# Trial: which single routes cost the most? Asks every route of a request set one at a time and notes time, CPU,
# what was read, and what Valhalla logged. As root: dear.py <container> <set.json> <out.jsonl> <pass> [bidirectional]
import json, math, os, re, subprocess, sys, time, urllib.error, urllib.request

box, source, out, name = sys.argv[1:5]
bidirectional = "bidirectional" in sys.argv
number = subprocess.run(["docker", "inspect", "-f", "{{.Id}}", box], capture_output=True, text=True, check=True).stdout.strip()
scope = f"/sys/fs/cgroup/system.slice/docker-{number}.scope"
log = open(f"/var/lib/docker/containers/{number}/{number}-json.log", errors="replace")
log.seek(0, 2)
CAR = {"auto": {"use_tolls": 0.5, "use_highways": 0.5, "use_ferry": 0.5, "speed_types": ["freeflow", "constrained", "predicted", "current"]}}
# over water, onto islands, and where no road leads
EXTRA = dict(
    belfast_glasgow=((54.597, -5.93), (55.861, -4.251)), mallorca_barcelona=((39.5696, 2.6502), (41.387, 2.169)),
    palermo_cagliari=((38.116, 13.361), (39.2238, 9.1217)), malta_palermo=((35.897, 14.462), (38.116, 13.361)),
    reykjavik_bergen=((64.146, -21.942), (60.391, 5.322)), torshavn_bergen=((62.0079, -6.7900), (60.391, 5.322)),
    helsinki_tallinn=((60.17, 24.938), (59.437, 24.754)), nicosia_athina=((35.186, 33.382), (37.984, 23.728)),
    ajaccio_nice=((41.9192, 8.7386), (43.7102, 7.262)), helgoland_hamburg=((54.1816, 7.8863), (53.551, 9.993)),
    paris_wien_spot=((48.8566, 2.3522), (48.2082, 16.3738)), lyon_wien_spot=((45.764, 4.8357), (48.2082, 16.3738)),
    prag_wien_spot=((50.076, 14.438), (48.2082, 16.3738)), gibraltar_malaga=((36.1408, -5.3536), (36.7213, -4.4214)),
    zermatt_bern=((46.0207, 7.7491), (46.948, 7.447)), sylt_hamburg=((54.9079, 8.3080), (53.551, 9.993)),
    venezia_padova=((45.4343, 12.3388), (45.4064, 11.8768)), juist_bremen=((53.6786, 6.9961), (53.0793, 8.8017)),
)  # fmt: skip


def state():
    v = dict(l.split() for l in open(f"{scope}/memory.stat"))
    read = sum(int(x[7:]) for l in open(f"{scope}/io.stat") for x in l.split() if x.startswith("rbytes="))
    return int(open(f"{scope}/cpu.stat").readline().split()[1]) / 1e6, int(v["pgmajfault"]), read, int(v["workingset_refault_file"])


def ask(kind, body):
    if bidirectional and "date_time" in body:
        body = body | {"prioritize_bidirectional": True}
    a = state()
    start = time.perf_counter()
    status, data = 0, b""
    try:
        with urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8002/route", json.dumps(body).encode()), timeout=120) as r:
            status, data = r.status, r.read()
    except urllib.error.HTTPError as error:
        status, data = error.code, error.read()
    except OSError as error:
        data = str(error).encode()
    seconds = time.perf_counter() - start
    b = state()
    time.sleep(0.003)  # (docker writes the log a moment later)
    text = log.read()
    marks = re.findall(r"(No convergence[^\"\\]*|(?:Forward|Reverse) search exhausted: n = [\d,]+|40\d::[^\"\\]*?)(?: request_id|\\|\"|$)", text)
    trip = json.loads(data).get("trip", {}).get("summary", {}) if status == 200 else {}
    at = [(round(l["lat"], 5), round(l["lon"], 5)) for l in body["locations"]]
    (la, lo), (lb, lp) = at[0], at[-1]
    crow = 6371 * 2 * math.asin(math.sqrt(math.sin(math.radians(lb - la) / 2) ** 2 + math.cos(math.radians(la)) * math.cos(math.radians(lb)) * math.sin(math.radians(lp - lo) / 2) ** 2))
    return dict(
        name=name, kind=kind, at=at, crow=round(crow), exclude=body.get("exclude_locations"), status=status, bytes=len(data), s=round(seconds, 3), cpu=round(b[0] - a[0], 3),
        major=b[1] - a[1], read_mb=round((b[2] - a[2]) / 1e6, 1), again_mb=round((b[3] - a[3]) * 4096 / 1e6, 1),
        km=trip.get("length"), min=trip.get("time", 0) / 60, ferry=trip.get("has_ferry"), marks=marks[:6],
    )  # fmt: skip


rows = []
with open(out, "a") as f:
    todo = [(c["kind"], c["body"]) for a in json.load(open(source))["route"] for c in a["calls"] if c["path"].endswith("/route")]
    for k, (a, b) in EXTRA.items():
        todo.append((k, {"locations": [{"lat": p[0], "lon": p[1], "type": "break"} for p in (a, b)], "costing": "auto", "costing_options": CAR, "alternates": 2, "date_time": {"type": 0}}))
    for kind, body in todo:
        rows.append(ask(kind, body))
        f.write(json.dumps(rows[-1]) + "\n")
print(f"== {name}: {len(rows)} routes, {sum(r['s'] for r in rows):.0f} s, CPU {sum(r['cpu'] for r in rows):.0f} s, read {sum(r['read_mb'] for r in rows):.0f} MB, major faults {sum(r['major'] for r in rows)}")
for r in sorted(rows, key=lambda r: -r["cpu"])[:25]:
    print({k: v for k, v in r.items() if k != "name"})
print("no convergence:", sum(any("No conv" in m for m in r["marks"]) for r in rows), flush=True)
