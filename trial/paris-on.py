"""Switches Paris on in this checkout only (the trial's runner): the licence's text and the list's line."""
import json
p = "scripts/data/transit-feeds.py"; t = open(p).read(); a = '    "ODbL-1.0": ("ODbL 1.0"'; assert a in t
open(p, "w").write(t.replace(a, '    "Licence-Mobilites-2021": ("Licence Mobilités", "https://cloud.fabmob.io/s/CJCEzKosfqqNBEx"),\n' + a, 1))
p = "scripts/data/transit-feeds.jsonl"; L = open(p).read().split("\n"); n = 0
for i, l in enumerate(L):
    if l.strip() and json.loads(l)["id"] == "fr-idfm":
        f = json.loads(l); del f["off"]; f["drop_agencies"] = ["TER"]; L[i] = json.dumps(f, ensure_ascii=False); n += 1
assert n == 1; open(p, "w").write("\n".join(L))
