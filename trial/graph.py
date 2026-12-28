"""graph.py WORK.json: what OWM_COUNT=1 says about the graph of its own (OWM_LB_GRAPH): summed over all questions, and every wrong_*."""
import collections, json, sys
W = json.load(open(sys.argv[1]))
for n in next(iter(W.values())):
    c = collections.Counter(); wrong = []
    for k, w in W.items():
        for f, v in w[n].get("stats", {}).items():
            if f.startswith("wrong"): wrong.append((k, f, v))
            if f.startswith("work_") or f in ("lb_settled", "lb_of_use"): c[f] += v
    print(n, {f: round(v / 1e6, 1) for f, v in c.items()}, "millions | wrong:", len(wrong), wrong[:10])
