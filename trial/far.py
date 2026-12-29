"""far.py OUT/work.json OUT/answers.json: Europe 29's shorter lower bounds. Every server against the first of its timetable (<timetable>-<mode>) and all against the first one:
answers in every detail, CPU (sum of the medians, and of the least), lines visited, and per phase how far the bounds went and how many stops they settled."""
import collections, json, statistics as st, sys
W, A = json.load(open(sys.argv[1])), json.load(open(sys.argv[2])); keys = list(W); names = list(W[keys[0]]); kind = lambda k: k.rsplit("-", 1)[0]; tt = lambda n: n.split("-")[0]
same = lambda a: {f: v for f, v in (a or {}).items() if f != "requestParameters"}; ref = {n: next(m for m in names if tt(m) == tt(n)) for n in names}; kinds = [*dict.fromkeys(map(kind, keys)), "ALL"]
of = lambda g: [k for k in keys if g in ("ALL", kind(k))]
print("== answers identical in every detail"); empty = [k for k in keys if not (A.get(f"{names[0]} {k}") or {}).get("itineraries")]
for n in names:
    if ref[n] != n: odd = [k for k in keys if same(A.get(f"{n} {k}")) != same(A.get(f"{ref[n]} {k}"))]; print(f"  {n:9} against {ref[n]}: {len(keys) - len(odd)} of {len(keys)}", odd[:12])
print(f"  ({len(empty)} questions without a trip)")
cpu = {n: {k: W[k][n]["cpu"] for k in keys} for n in names}; stat = lambda n, k, f: W[k][n].get("stats", {}).get(f, 0)
def table(title, f, base):
    print(f"== {title}"); print("  " + " " * 9 + f"{names[0]:>11}" + "".join(f"{n:>9}" for n in names))
    for g in kinds:
        v = {n: f(n, of(g)) for n in names}; print(f"  {g:9}{v[names[0]]:11.0f}" + "".join(f"{v[n] / v[base(n)]:9.3f}" if v[base(n)] else "        -" for n in names))
if all(len(v) for v in cpu[names[0]].values()):
    table("CPU, sum of the medians [ms], each against its own timetable's first", lambda n, ks: sum(st.median(cpu[n][k]) for k in ks), lambda n: ref[n])
    table("CPU, sum of the medians [ms], all against the first", lambda n, ks: sum(st.median(cpu[n][k]) for k in ks), lambda n: names[0])
    turns = len(cpu[names[0]][keys[0]]); print("== CPU per turn against its own timetable's first")
    for n in names: print(f"  {n:9}", *(f"{sum(cpu[n][k][t] for k in keys) / sum(cpu[ref[n]][k][t] for k in keys):.3f}" for t in range(turns)))
    print("== CPU per question [ms]: p50, p95, and the ones over 10 % and 50 ms dearer than its own timetable's first")
    for n in names:
        m = {k: min(cpu[n][k]) for k in keys}; r = {k: min(cpu[ref[n]][k]) for k in keys}; x = sorted(m.values()); d = sorted(((m[k] - r[k], k) for k in keys if m[k] > 1.1 * r[k] and m[k] - r[k] > 50), reverse=True)
        print(f"  {n:9} {x[len(x) // 2]:6.0f} {x[int(.95 * len(x))]:6.0f}  {len(d):3}", ", ".join(f"{k} +{v:.0f}" for v, k in d[:6]))
table("lines visited (n_routes_visited), each against its own timetable's first", lambda n, ks: sum(stat(n, k, "n_routes_visited") for k in ks), lambda n: ref[n])
table("lines visited, all against the first", lambda n, ks: sum(stat(n, k, "n_routes_visited") for k in ks), lambda n: names[0])
fields = sorted({f for w in W.values() for n in names for f in w[n].get("stats", {}) if f.startswith("lb_") and f.endswith("_radius")})
if fields:
    print("== the bounds by phase: median radius [min] where the phase ran (questions) / stops settled [thousands], all questions; closest start: lb_start")
    for n in names:
        ks = [k for k in keys if "lb_start" in W[k][n].get("stats", {})]; print(f"  {n:9} closest start {st.median([stat(n, k, 'lb_start') for k in ks]) if ks else '-'} |", " | ".join(
            f"{f[3:-7]} {st.median(v):.0f} ({len(v)}) / {sum(stat(n, k, f[:-6] + 'settled') for k in keys) / 1000:.0f}" for f in fields if (v := [stat(n, k, f) for k in keys if stat(n, k, f)])))
    print(f"== {names[0]} by kind of question: closest start, then the radius of each phase (medians)")
    for g in kinds: print(f"  {g:9}", f"{st.median([stat(names[0], k, 'lb_start') for k in of(g)]):6.0f}", " ".join(f"{f[3:-7]} {st.median(v):.0f}" for f in fields if (v := [stat(names[0], k, f) for k in of(g) if stat(names[0], k, f)])))
