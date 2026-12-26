# probe.py OUT: a plan through the gateway twice a second, as the app asks, until killed.
import json, sys, threading, time, urllib.request
out = open(sys.argv[1], "a", buffering=1)
def ask(i):
    t = time.time()
    u = f"http://127.0.0.1:8080/api/transit/v6/plan?fromPlace=49.5999,6.1342&toPlace=49.4940,5.9860&time=2026-12-28T{7 + i % 10:02}:{i % 60:02}:00Z"
    try:
        with urllib.request.urlopen(u, timeout=15) as r:
            ok = "ok" if json.load(r)["itineraries"] else "empty"
    except Exception as e:
        ok = str(getattr(e, "code", type(e).__name__))
    out.write(f"{t:.2f} {time.time() - t:.2f} {ok}\n")
i = 0
while True:
    threading.Thread(target=ask, args=(i,), daemon=True).start()
    i += 1
    time.sleep(0.5)
