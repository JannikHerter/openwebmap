"""caps.py OUT/work.json ANSWERS.json REFERENCE [SOURCES.json]: every server against the reference: answers that are gone, later or better, and the CPU by kind of question.
With SOURCES.json (the datasets of each timetable in order): what OWM_COUNT counted, by country."""
import collections, json, sys
W, A, ref = json.load(open(sys.argv[1])), json.load(open(sys.argv[2])), sys.argv[3]; keys = list(W); names = list(W[keys[0]]); kind = lambda k: k.rsplit("-", 1)[0]
def trips(a): return {(i["startTime"][:16], i["endTime"][:16], i["transfers"]) for i in (a or {}).get("itineraries", [])}
def label(a, s): return " ".join(f"{x[5:16]}-{y[5:16]}/{t}" for x, y, t in sorted(s)[:3])
for n in names:
    if n == ref: continue
    c = collections.Counter(); bad = []; by = collections.defaultdict(collections.Counter)
    for k in keys:
        a, b = trips(A[f"{ref} {k}"]), trips(A[f"{n} {k}"])
        gone = [x for x in a if not any(y[0] >= x[0] and y[1] <= x[1] and y[2] <= x[2] for y in b)]; new = [y for y in b if not any(x[0] >= y[0] and x[1] <= y[1] and x[2] <= y[2] for x in a)]
        what = "same" if a == b else "nothing found any more" if a and not b else "worse" if gone and not new else "better" if new and not gone else "both" if gone else "equal ones"
        c[what] += 1; by[kind(k)][what] += 1
        if gone: bad.append(f"      {k} {what}: gone {label(None, gone)} | instead {label(None, new or b)}")
    print(f"== {n} against {ref}: {dict(c)}"); print("     ", {k: dict(v) for k, v in by.items() if set(v) - {"same"}})
    for l in bad[:25]: print(l)
    if n.split("-")[0] == ref.split("-")[0]:
        same = lambda a: {f: v for f, v in (a or {}).items() if f != "requestParameters"}; odd = [k for k in keys if same(A[f"{ref} {k}"]) != same(A[f"{n} {k}"])]
        print(f"      identical in every detail: {len(keys) - len(odd)} of {len(keys)}", odd[:20])
cpu = collections.defaultdict(lambda: collections.Counter())
for k in keys:
    if all(W[k][n]["cpu"] for n in names):
        for n in names: cpu[kind(k)][n] += min(W[k][n]["cpu"]); cpu["ALL"][n] += min(W[k][n]["cpu"])
print("== CPU, the least of the turns, against", ref)
for g, v in cpu.items(): print(f"  {g:9} {v[ref]:9.0f} ms ", "  ".join(f"{n} {v[n] / max(1e-9, v[ref]):.3f}" for n in names))
if len(sys.argv) > 4:
    src = json.load(open(sys.argv[4]))
    for n in names:
        if n not in src: continue
        T = collections.defaultdict(lambda: collections.defaultdict(collections.Counter)); R = collections.defaultdict(list)
        for k in keys:
            for f, v in W[k][n].get("stats", {}).items():
                if f == "lb_radius": R[kind(k)].append(v)
                for w in ("stops_touched", "stop_visits", "lb_settled", "lb_of_use"):
                    if f == w: T[kind(k)][w]["all"] += v; T["ALL"][w]["all"] += v
                    elif f.startswith(w + "_src_"):
                        i = f.rsplit("_", 1)[1]; land = src[n][int(i)].split("-")[0] if i.isdigit() and int(i) < len(src[n]) else i
                        T[kind(k)][w][land] += v; T["ALL"][w][land] += v
        print(f"== {n}: counted by kind of question and country (thousands)")
        for g, t in T.items():
            print(f"  {g}, radius median {sorted(R[g])[len(R[g]) // 2] if R[g] else '-'} min, of use {t['lb_of_use']['all'] / max(1, t['lb_settled']['all']):.0%} of the settled")
            for w, c in t.items(): print(f"     {w:14}", " ".join(f"{l} {v / 1000:.0f}" for l, v in c.most_common(14)))
