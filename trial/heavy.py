"""The three longest extra searches of the serial run, from motis.jsonl on stdin."""
import gzip, json
log = json.load(gzip.open("out/serial.json.gz"))["log"]
far = sorted((l for l in log if l["svc"] == "main" and l["far"]), key=lambda l: -l["cpu"])
want = []
for l in far:
    if l["q"] not in want: want.append(l["q"])
    if len(want) == 3: break
import sys
seen = {}
for line in sys.stdin:
    j = json.loads(line)
    if j["far"] and j["q"] in want and j["q"] not in seen:
        j.pop("res"); seen[j["q"]] = j; print(json.dumps(j))
