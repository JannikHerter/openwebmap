"""days.py OLD NEW: what differs between two outputs of apply"""
import collections, sys
def load(p):
    F, T, C, A = {}, collections.defaultdict(dict), collections.defaultdict(set), 0
    for l in open(p, encoding="utf-8"):
        x = l.rstrip("\n").split("\t")
        if x[0] == "F": F[x[1]] = [int(y) for y in x[2:]]
        elif x[0] == "T": T[x[1].split("/")[-1], x[2]][int(x[3])] = (x[5], *map(float, x[6:10]))
        elif x[0] == "C": C[x[1].split("/")[-1], x[2]].add(int(x[3]))
        else: A += 1
    return F, T, C, A
o, n = map(load, sys.argv[1:3])
print("==", *sys.argv[1:3]); print("feeds: entities, ok, failed, not found", [sum(v[i] for v in o[0].values()) for i in range(4)], [sum(v[i] for v in n[0].values()) for i in range(4)], "added", o[3], n[3])
K = collections.Counter(); per = collections.defaultdict(collections.Counter); ex = collections.defaultdict(list)
def note(kind, k, *more):
    K[kind] += 1; per[kind][k[0]] += 1
    if len(ex[kind]) < 6: ex[kind].append((k[0], k[1][:30], *more))
for k in o[1].keys() | n[1].keys():
    a, b = o[1].get(k, {}), n[1].get(k, {})
    if a.keys() != b.keys():
        if a and b: note("other day", k, {d: a[d][1:] for d in a.keys() - b.keys()}, {d: b[d][1:] for d in b.keys() - a.keys()})
        elif a: note("only before", k, a)
        else: note("only now", k, b)
    for d in a.keys() & b.keys():
        if a[d] != b[d]: m = max(abs(x - y) for x, y in zip(a[d][1:], b[d][1:])); note("same day, " + ("cancelled differs" if a[d][0] != b[d][0] else "1 min" if m <= 1 else "2-5 min" if m <= 5 else "6-30 min" if m <= 30 else "over 30 min"), k, a[d], b[d])
        else: K["same"] += 1
for name, s in (("before", o), ("now", n)):
    H = collections.Counter(); 
    for k, v in s[1].items():
        for d, x in v.items(): H["over 12 h" if max(-x[3], x[4]) > 720 else "over 3 h" if max(-x[3], x[4]) > 180 else "over 1 h" if max(-x[3], x[4]) > 60 else "less"] += 1
    print(name, "largest shift of a trip:", dict(H), "| cancelled without a copy", sum(map(len, s[2].values())))
for k in o[2].keys() | n[2].keys():
    if o[2].get(k) != n[2].get(k): note("cancelled on other days", k, o[2].get(k), n[2].get(k))
for kind, c in sorted(K.items()):
    print(f"{c:7} {kind}", dict(per[kind].most_common(12)) if kind in per else "")
    for e in ex[kind]: print("          ", str(e)[:330])
