"""marks.py WORK.json SERVER…: the work each way to bound the search would leave (OWM_COUNT=2), against today's full circle, by kind of question."""
import collections, json, sys
W = json.load(open(sys.argv[1])); kind = lambda k: k.rsplit("-", 1)[0]
for n in sys.argv[2:]:
    T = collections.defaultdict(collections.Counter); wrong = []
    for k, w in W.items():
        for f, v in w[n].get("stats", {}).items():
            if f.startswith("wrong"): wrong.append((k, f, v))
            if f.startswith("work_"): T[kind(k)][f] += v; T["ALL"][f] += v
    for what in ("edges", "stops"):
        ways = [x for x in ("best", "time4", "time8", "time16", "place4", "place8", "place16")]
        print(f"== {n}: {what}, share of today's circle that is left\n   {'':9}{'now (k)':>10} " + " ".join(f"{x:>8}" for x in ways))
        for g, t in T.items():
            now = t[f"work_{what}_now"]; print(f"   {g:9}{now / 1000:10.0f} " + " ".join(f"{t[f'work_{what}_{x}'] / max(1, now):8.1%}" for x in ways))
    print(f"   wrong: {len(wrong)}", wrong[:20], f"| questions without counts: {sum(not any(f.startswith('work_') for f in w[n].get('stats', {})) for w in W.values())} of {len(W)}")
