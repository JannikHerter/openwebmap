"""Compares answers of transit-ask with known right ones: check.py <answers.jsonl> <truth.tsv> <midnight, minutes since 1970>

truth: kind, from, to, "departure,arrival,rides;..." for departures from 420 to 540, as `transit-lab ask` writes it."""
import json
import sys

base = int(sys.argv[3])
same = differ = journeys = 0
size = []
for line, right in zip(open(sys.argv[1]), open(sys.argv[2])):
    a = json.loads(line)
    kind, start, end, text = right.rstrip("\n").split("\t")
    truth = [tuple(map(int, j.split(","))) for j in text.split(";") if j]
    until = min(540, a["searched"][1] - base + 1)
    ours = [(j["departure"] - base, j["arrival"] - base, len(j["legs"])) for j in a["journeys"]]
    size.append((a["bytes"], a["roundTrips"]))
    x, y = [j for j in ours if j[0] < until], [j for j in truth if j[0] < until]
    journeys += len(y)
    if x == y:
        same += 1
    else:
        differ += 1
        print(kind, start, end, "missing", [j for j in y if j not in x], "more", [j for j in x if j not in y])
size.sort()
print(f"{same} the same, {differ} differ, {journeys} journeys; bytes p50 {size[len(size)//2][0]}, p95 {size[len(size)*95//100][0]}, round trips {max(s[1] for s in size)}")
