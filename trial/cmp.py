#!/usr/bin/env python3
"""cmp.py answers.json A B: are B's answers to A's questions the same or better? A trip is (start, end, changes);
one of A's is kept when B has one that starts no earlier, ends no later and changes no more often."""
import collections, datetime, json, re, sys
# (without the rows' places in the timetable files, which move when other lines leave a file)
R = json.loads(re.sub(r'"source": ?"[^"]*"', '"source": ""', open(sys.argv[1]).read())); a, b = sys.argv[2:4]
def its(r): return [(datetime.datetime.fromisoformat(i["startTime"].replace("Z", "+00:00")).timestamp(), datetime.datetime.fromisoformat(i["endTime"].replace("Z", "+00:00")).timestamp(), i["transfers"], " > ".join(f"{l.get('displayName') or l.get('routeShortName')}({l.get('tripId', '').split('_')[2] if l.get('tripId', '').count('_') > 1 else ''})" for l in i["legs"] if l["mode"] != "WALK")) for i in (r.get("itineraries", []) if isinstance(r, dict) else [])]
n = collections.Counter(); show = []
for k in [k[len(a) + 1:] for k in R if k.startswith(a + " ")]:
    x, y = its(R[f"{a} {k}"][3]), its(R[f"{b} {k}"][3]); s = k.split("-")[0]
    if R[f"{a} {k}"][3] == R[f"{b} {k}"][3]: n[s, "identical"] += 1; continue
    if [i[:3] for i in x] == [i[:3] for i in y]: n[s, "same times, other name or stop"] += 1; what = "names"
    else:
        lost = [i for i in x if not any(j[0] >= i[0] and j[1] <= i[1] and j[2] <= i[2] for j in y)]
        # a later one pushed off a full list isn't lost: the next page has it
        real = [i for i in lost if y and i[0] <= max(j[0] for j in y)]
        what = "WORSE" if real or (x and not y) else "better or more"; n[s, what] += 1
    if what != "names" or len(show) < 6:
        f = lambda v: "; ".join(f"{datetime.datetime.fromtimestamp(i[0], datetime.timezone.utc):%d. %H:%M}-{datetime.datetime.fromtimestamp(i[1], datetime.timezone.utc):%H:%M} {i[2]}x {i[3]}" for i in v)
        show.append(f"{what} {k}\n   {a}: {f([i for i in x if i[:3] not in {j[:3] for j in y}] or x[:1])}\n   {b}: {f([j for j in y if j[:3] not in {i[:3] for i in x}] or y[:1])}")
for k, v in sorted(n.items()): print(f"{k[0]:6} {k[1]}: {v}")
print("\n".join(show[:40]))
