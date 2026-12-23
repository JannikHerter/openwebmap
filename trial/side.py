"""side.py BENCH DATA OUT DEPARTURE|- PORT_OLD PORT_NEW FEED…: bench-transit.py direct against two servers, one request at a time, taking turns."""
import importlib.util as u, json, os, sys, threading
bench, data, out, now, old, new, *feeds = sys.argv[1:]
lock = threading.Lock()
def run(name, port):
    s = u.spec_from_file_location("bench_" + name, bench); b = u.module_from_spec(s); s.loader.exec_module(b)
    if now != "-": b.departure = lambda _: now
    get = b.get
    def one(url):
        with lock: return get(url)
    b.get = one
    b.direct(f"http://127.0.0.1:{port}/api", f"{out}/{name}", data, feeds, per_feed=int(os.environ["PER_FEED"]), raptor=os.environ["RAPTOR"] == "1")
ts = [threading.Thread(target=run, args=a) for a in (("old", old), ("new", new))]
[t.start() for t in ts]; [t.join() for t in ts]
a, b = (json.load(open(f"{out}/{n}/_times.json"))["times"] for n in ("old", "new"))
for kind in ("plan-", "stop-", "trip-", "all-"):
    ks = [k for k in a if k.startswith(kind) and k in b]
    if not ks: continue
    x = sorted(b[k][0] / a[k][0] for k in ks); p = lambda d, q: sorted(d[k][0] for k in ks)[int(q * (len(ks) - 1))] * 1000
    print(f"{kind} n={len(ks)} old p50 {p(a,.5):.0f} p95 {p(a,.95):.0f} max {p(a,1):.0f} sum {sum(a[k][0] for k in ks):.1f} s | new p50 {p(b,.5):.0f} p95 {p(b,.95):.0f} max {p(b,1):.0f} sum {sum(b[k][0] for k in ks):.1f} s | ratio p10 {x[len(x)//10]:.2f} median {x[len(x)//2]:.2f} p90 {x[len(x)*9//10]:.2f}")
