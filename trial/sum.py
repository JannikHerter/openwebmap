"""sum.py CHANGES CONFIG: how many change times a file gives are shorter, longer or gone, today and with nigiri-transfers. First search
profile (default: step-free too), then the walks' one."""
import collections as C, re, sys
N = C.defaultdict(C.Counter); S = []; ids = sorted(re.findall(r"^    ([a-z0-9-]+):\n      path:", open(sys.argv[2]).read(), re.M)); ex = []
for l in open(sys.argv[1]):
    r = l.rstrip("\n").split("\t")
    if r[0] == "S": S.append((int(r[1]), ids[int(r[2])] if int(r[2]) < len(ids) else r[2], *map(int, r[3:]))); continue
    if r[0] == "X": raise SystemExit(f"NOT COMPARED: the two timetables have {r[1]} and {r[2]} places")
    if r[0] != "P": continue
    _, f, a, b, s, d0, w0, d1, w1 = r; f += " (at one stop)" * (a == b); s = int(s); c = N[f]; c["n"] += 1
    for k, m in (("now", d0), ("given", d1), ("now foot", w0), ("given foot", w1)):
        m = int(m)
        if m == -2: c[k, "unknown stop"] += 1
        elif m == -1: c[k, "gone"] += 1
        elif m * 60 <= s - 60: c[k, "shorter by 1 min+"] += 1
        elif m * 60 < s: c[k, "shorter by seconds"] += 1
        elif m * 60 >= s + 60: c[k, "longer by 1 min+"] += 1
        elif m * 60 > s: c[k, "longer by seconds"] += 1
        else: c[k, "exact"] += 1
    if d1 not in ("-1", "-2") and int(d1) * 60 < s or w1 not in ("-1", "-2") and int(w1) * 60 < s: ex.append((f, s, d0, w0, d1, w1))
for f, c in sorted(N.items(), key=lambda x: -x[1]["n"]):
    print(f, c["n"]); [print(f"   {k:10}", ", ".join(f"{a} {v}" for (q, a), v in sorted((x for x in c.items() if x[0] != "n"), key=lambda x: -x[1]) if q == k)) for k in ("now", "given", "now foot", "given foot")]
print("\nstill shorter with the change:", len(ex), ex[:10])
print("\nall changes per file (profile, file, all, gone, new, a minute longer, more, shorter), only with a difference")
for s in S:
    if any(s[3:]): print(*s)
print("sum", *[(p, [sum(x[i] for x in S if x[0] == p) for i in range(2, 8)]) for p in (0, 1)])
