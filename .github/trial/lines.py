# Trial: do lanes and speed limits take longer on the next graph, or only for lines from an older map?
# lines.py <mix.json> <out.json>: each line of the load test one at a time, as it was saved, and again with the
# line of a fresh route between the same ends. `edge_walk` says whether the line still fits the graph's edges.
import collections, json, statistics, sys, time, urllib.error, urllib.request


def ask(path, body):
    start = time.perf_counter()
    try:
        with urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8002" + path, json.dumps(body).encode()), timeout=60) as r:
            return (time.perf_counter() - start) * 1000, json.load(r)
    except urllib.error.HTTPError as e:
        e.read()
        return (time.perf_counter() - start) * 1000, None


def points(line):
    out, at, i = [], [0, 0], 0
    while i < len(line):
        for k in (0, 1):
            value = shift = 0
            while True:
                b = ord(line[i]) - 63
                i += 1
                value |= (b & 31) << shift
                shift += 5
                if b < 32:
                    break
            at[k] += ~(value >> 1) if value & 1 else value >> 1
        out.append((at[0] / 1e6, at[1] / 1e6))
    return out


def measure(path, body):
    fits = ask(path, {**body, "shape_match": "edge_walk"})[1] is not None
    ask(path, body)  # (from the disk: doesn't count)
    ms, answer = min((ask(path, body) for _ in range(3)), key=lambda x: x[0])
    return {"fits": fits, "ms": ms, "ok": answer is not None}


calls = {}
for arrival in json.load(open(sys.argv[1]))["route"]:
    for c in arrival["calls"]:
        if c["kind"] in ("lanes", "speed limits"):
            calls.setdefault((c["kind"], c["body"]["encoded_polyline"]), c)
rows = []
for (kind, line), c in list(calls.items())[:500]:
    path, ends = c["path"].removeprefix("/api/route"), points(line)
    row = {"kind": kind, "points": len(ends), "saved": measure(path, c["body"])}
    trip = ask("/route", {"costing": "auto", "locations": [{"lat": p[0], "lon": p[1]} for p in (ends[0], ends[-1])]})[1]
    if trip:
        row["fresh"] = measure(path, {**c["body"], "encoded_polyline": trip["trip"]["legs"][0]["shape"]})
    rows.append(row)
json.dump(rows, open(sys.argv[2], "w"))


def show(name, ms):
    ms = sorted(ms)
    if ms:
        print(f"{name:<44} n {len(ms):>4}  middle {statistics.median(ms):>6.1f}  95 % {ms[int(len(ms) * 0.95)]:>6.1f}  slowest {ms[-1]:>6.1f} ms")


for kind in ("lanes", "speed limits"):
    of = [r for r in rows if r["kind"] == kind]
    for which in ("saved", "fresh"):
        got = [r[which] for r in of if which in r]
        show(f"{kind}, {which} lines", [x["ms"] for x in got])
        for fits in (True, False):
            show(f"  … that {'fit' if fits else 'do not fit'} the graph", [x["ms"] for x in got if x["fits"] == fits])
        print("  answers:", dict(collections.Counter(x["ok"] for x in got)))
