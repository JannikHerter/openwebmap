#!/usr/bin/env python3
"""boardcheck.py PORT FEEDS_DIR: the board of each new file's 8 busiest stops on Wednesday 13 January 2027 (4 January for BlaBlaCar) against the file's own departures."""
import collections, csv, datetime, glob, io, json, os, sys, urllib.parse, urllib.request, zipfile
port, d = sys.argv[1:3]
def get(p, **q):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{p}?" + urllib.parse.urlencode(q), timeout=60) as f: return json.load(f)
    except urllib.error.HTTPError as e: return {"error": f"{e.code} {e.read()[:200]}"}
    except Exception as e: return {"error": str(e)}
for f in sorted(glob.glob(d + "/*.zip")):
    i = os.path.basename(f)[:-9]; day = datetime.date(2027, 1, 13)
    if i in ("de", "nl", "lu", "ch") or i.startswith(("fr-", "cz-")): continue
    if "blabla" in i: day = datetime.date(2027, 1, 4)
    z = zipfile.ZipFile(f); T = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig")) if n in z.namelist() else []
    ymd = day.strftime("%Y%m%d"); wd = day.strftime("%A").lower()
    on = {x["service_id"] for x in T("calendar.txt") if x[wd] == "1" and x["start_date"] <= ymd <= x["end_date"]}
    for x in T("calendar_dates.txt"):
        if x["date"] == ymd: (on.add if x["exception_type"] == "1" else on.discard)(x["service_id"])
    trips = {t["trip_id"] for t in T("trips.txt") if t["service_id"] in on}; n = collections.Counter(); last = {}
    for x in T("stop_times.txt"):
        if x["trip_id"] in trips: n[x["stop_id"]] += 1
    names = {s["stop_id"]: s["stop_name"] for s in T("stops.txt")}
    print(f"\n== {i}: {len(trips)} trips on {day}")
    for s, c in n.most_common(8):
        got = {}; cur = None; err = ""; first = None
        for _ in range(40):
            q = dict(stopId=f"{i}_{s}", n=100, radius=0, exactRadius="true", **({"pageCursor": cur} if cur else {"time": f"{day}T00:00:00Z"}))
            r = get("v6/stoptimes", **q)
            if "error" in r: err = r["error"]; break
            l = r["stopTimes"]; first = first if first is not None else len(l)
            for x in l: got[x["tripId"], x["place"].get("scheduledDeparture")] = x
            cur = r.get("nextPageCursor")
            if not l or not cur or max((x["place"].get("scheduledDeparture") or "") for x in l)[:10] > str(day): break
        g = [x for (t, e), x in got.items() if t.startswith(ymd)]
        print(f"  {s} {names.get(s)}: file {c}, board {len(g)} (first page {first}) {err}", "" if g or not got else list(got)[:2])
