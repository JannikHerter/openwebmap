#!/usr/bin/env python3
"""lost.py QUESTIONS PORT_TODAY PORT_NEW: is every trip of today's first list still found with the new timetable, in its first list
or by paging on ("later"/"earlier", as the apps' buttons do)? Found: one that starts no earlier, ends no later, changes no more often."""
import concurrent.futures, datetime, json, sys, urllib.parse, urllib.request
sys.argv, args = ["europe.py", "/tmp/lost", sys.argv[1], "60"], sys.argv[1:]
src = open(__file__.replace("lost.py", "europe.py")).read(); src = src[:src.index("def ask(")]; exec(src)   # the same questions, the same requests
ts = lambda s: datetime.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
its = lambda j: [(ts(i["startTime"]), ts(i["endTime"]), i["transfers"]) for i in j.get("itineraries", [])]
hm = lambda i: f"{datetime.datetime.fromtimestamp(i[0], datetime.timezone.utc):%d. %H:%M}-{datetime.datetime.fromtimestamp(i[1], datetime.timezone.utc):%d. %H:%M} {i[2]}x"
def one(k):
    kind = k.split("-")[0]; a, b = [request(int(p), qs[k], kind) for p in args[1:3]]
    x = json.loads(get(*a)[2]); first = json.loads(get(*b)[2]); y = its(first); pages = 0
    left = lambda: [i for i in its(x) if not any(j[0] >= i[0] and j[1] <= i[1] and j[2] <= i[2] for j in y)]
    at_first = left(); p = first
    for way in ("nextPageCursor", "previousPageCursor"):   # (both: a full first list pushes a trip to either side)
        p = first
        for n in range(8):
            if not left() or not p.get(way): break
            p = json.loads(get(b[0] + "&pageCursor=" + urllib.parse.quote(p[way]), b[1])[2]); y += its(p); pages += 1
            if not p.get("itineraries") and n > 2: break
    return k, len(its(x)), at_first, left(), pages
total = 0
with concurrent.futures.ThreadPoolExecutor(3) as ex:
    r = list(ex.map(one, qs))
print(f"{len(r)} questions, {sum(n for _, n, *_ in r)} trips in today's first lists; not in the new first list: {sum(len(f) for _, _, f, *_ in r)} trips of {sum(bool(f) for _, _, f, *_ in r)} questions; not found by paging on either: {sum(len(l) for *_, l, _ in r)}")
for k, n, f, l, pages in r:
    if f: print(f"{k}: {len(f)} of {n} later, {len(l)} not found after {pages} pages" + "".join(f"\n    NOT FOUND {hm(i)}" for i in l))
