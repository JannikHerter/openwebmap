"""why.py CHANGES CONFIG OWN: the changes without a time of the publisher's that differ, and the places whose own time to change does"""
import collections as C, re, sys
ids = sorted(re.findall(r"^    ([a-z0-9-]+):\n      path:", open(sys.argv[2]).read(), re.M)); T, D, U = C.defaultdict(list), C.Counter(), []
for l in open(sys.argv[1]):
    r = l.rstrip("\n").split("\t")
    if r[0] == "X": raise SystemExit("NOT COMPARED " + l)
    if r[0] == "T": T[ids[int(r[1])]].append((r[2], int(r[3]), int(r[4])))
    if r[0] == "D":
        f, a, b = ids[int(r[2])], *r[3:5]; now, new, *own = map(int, r[5:]); ok = new == max(now, own[1], own[3]) and (own[0] != own[1] or own[2] != own[3])
        D[r[1], f, "explained by a place's own time" if ok else "NOT explained"] += 1
        if not ok: U.append(r)
print("changes without a given time that differ:", sum(D.values())); [print("  ", *k, v) for k, v in sorted(D.items())]; print("not explained:", U[:20])
print("places whose own time to change differs:"); [print("  ", f, len(v), dict(C.Counter((a, b) for _, a, b in v).most_common(6)), v[:5]) for f, v in sorted(T.items())]
