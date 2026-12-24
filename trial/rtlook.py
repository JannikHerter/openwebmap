#!/usr/bin/env python3
"""rtlook.py DIR [ID...]: what each realtime copy has: updates, alerts, and how a stop is named (by its number in the trip or by its id only). A small protobuf reader, no library."""
import collections, os, sys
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
        elif w == 5: i += 4
        else: raise ValueError(w)
T = collections.Counter(); rows = []
for n in sorted(os.listdir(sys.argv[1])):
    c = collections.Counter()
    try:
        for f, v in fields(open(os.path.join(sys.argv[1], n), "rb").read()):
            if f != 2: continue
            for g, e in fields(v):
                if g == 3:
                    c["trips"] += 1
                    for h, s in fields(e):
                        if h == 2:
                            k = {a: x for a, x in fields(s)}; c["stops"] += 1; c["both" if 1 in k and 4 in k else "number" if 1 in k else "id only" if 4 in k else "neither"] += 1
                        if h == 1 and any(a == 4 and x == 3 for a, x in fields(s)): c["cancelled"] += 1
                elif g == 4: c["vehicles"] += 1
                elif g == 5: c["alerts"] += 1
    except Exception as e: c["broken"] += 1
    T.update(c); rows.append((n, dict(c)))
print("all", dict(T))
for n, c in rows:
    if c.get("id only") or c.get("neither") or any(k in n for k in ("distribus", "eurostar", "tac-mobilite", "sncf", "eva-d", "cts")): print(n, c)
