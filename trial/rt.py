#!/usr/bin/env python3
"""rt.py fetch FEEDS.json DIR: every realtime feed once, one request per publisher at a time.
rt.py serve DIR PORT: serves the copies to MOTIS as the transit service does (503 without one)."""
import collections, concurrent.futures, http.server, json, os, sys, time, urllib.parse, urllib.request
def fetch(feeds, out):
    os.makedirs(out, exist_ok=True); hosts = collections.defaultdict(list); log = []
    gaps = json.load(open(os.path.join(os.path.dirname(feeds), "gtfsrt-hosts.json")))
    for f in json.load(open(feeds)):
        if f.get("adapter"): continue  # (not protobuf: our transit service translates them)
        hosts[urllib.parse.urlparse(f["url"]).netloc].append(f)
    def host(name):
        for i, f in enumerate(hosts[name]):
            if i: time.sleep(max(gaps.get(name, 0) + 1, 0.5))
            try:
                with urllib.request.urlopen(urllib.request.Request(f["url"], headers={"User-Agent": "gtfs-realtime-client"}), timeout=25) as r: b = r.read(64 << 20)
                if b[:1] != b"\n": raise ValueError(f"no protobuf: {b[:40]!r}")
                open(os.path.join(out, f["id"]), "wb").write(b); log.append((f["id"], len(b)))
            except Exception as e: log.append((f["id"], str(e)[:80]))
    with concurrent.futures.ThreadPoolExecutor(8) as ex: list(ex.map(host, hosts))
    ok = [l for l in log if isinstance(l[1], int)]
    print(f"{len(ok)} of {len(log)} feeds, {sum(l[1] for l in ok) / 1e6:.1f} MB; the biggest: {sorted(ok, key=lambda l: -l[1])[:8]}")
    for l in log:
        if l not in ok: print("  failed:", *l)
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        p = os.path.join(sys.argv[2], os.path.basename(self.path))
        b = open(p, "rb").read() if os.path.isfile(p) else b""
        self.send_response(200 if b else 503); self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass
if sys.argv[1] == "fetch": fetch(*sys.argv[2:4])
else: http.server.ThreadingHTTPServer(("0.0.0.0", int(sys.argv[3])), H).serve_forever()
