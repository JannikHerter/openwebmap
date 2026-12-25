#!/usr/bin/env python3
"""rtids.py FEED.zip OUTDIR URL…: one copy of each live feed: how many of its trips and stops does the timetable have?"""
import collections, csv, io, sys, time, urllib.request, zipfile
z = zipfile.ZipFile(sys.argv[1])
col = lambda f, c: {r[c] for r in csv.DictReader(io.TextIOWrapper(z.open(f), "utf-8-sig"), skipinitialspace=True)}
trips, stops = col("trips.txt", "trip_id"), col("stops.txt", "stop_id")
def fields(b):
    i = 0
    def var():
        nonlocal i; r = s = 0
        while True:
            c = b[i]; i += 1; r |= (c & 127) << s; s += 7
            if c < 128: return r
    while i < len(b):
        k = var(); w = k & 7
        if w == 0: yield k >> 3, var()
        elif w == 2: n = var(); yield k >> 3, b[i:i + n]; i += n
        elif w == 1: i += 8
        else: i += 4
for n, url in enumerate(sys.argv[3:]):
    if n: time.sleep(20)
    try: b = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "OpenWebMap-data-scripts"}), timeout=60).read()
    except Exception as e: print(url, "FAILED", e); continue
    c = collections.Counter(); ex = []
    for f, v in fields(b):
        if f == 1: c["header time"] = dict(fields(v)).get(3, 0)
        if f != 2: continue
        c["entities"] += 1
        for g, e in fields(v):
            if g == 3:  # trip update
                c["trip updates"] += 1
                for h, s in fields(e):
                    if h == 1:
                        t = dict(fields(s)); i = t.get(1, b"").decode(); c["trip known" if i in trips else "trip unknown"] += 1; c["relationship %d" % t.get(4, 0)] += 1
                        if i not in trips and len(ex) < 4: ex.append(i)
                    if h == 2:
                        d = dict(fields(s)); i = d.get(4, b"").decode(); c["stop known" if i in stops else "stop unknown" if i else "stop by number"] += 1
            if g == 4: c["vehicles"] += 1
            if g == 5: c["alerts"] += 1
    c["seconds old"] = int(time.time()) - c.pop("header time", 0)
    print(url, len(b), "bytes", dict(c), ex)
