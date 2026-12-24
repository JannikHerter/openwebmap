import json,sys
rows=[json.loads(l) for l in open(sys.argv[1])]
kinds=sorted({k for r in rows for k in r["latency"]})
for r in rows:
    v=r["usage"]["containers"]["valhalla"]
    print(r["label"],r["seconds"],r["errors"],"stall ms",r["usage"]["host"]["ioStallMs"],"| valhalla", {k:round(v[k]) for k in v})
print("kind".ljust(28),*[r["label"][:16].rjust(16) for r in rows])
for k in kinds:
    print(k.ljust(28),*[(f'{r["latency"][k]["p50"]:.0f}/{r["latency"][k]["p95"]:.0f}/{r["latency"][k]["failed"]}' if k in r["latency"] else "-").rjust(16) for r in rows])
