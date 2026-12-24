"""GTFS-RT trip updates as lines for the lab: rt.py feed.pb... > delays.tsv

trip id, start date, state (0 runs, 1 added, 3 cancelled), then per stop that says something:
sequence,stop,arrival delay,departure delay,arrival time,departure time,skipped (empty: nothing said)."""
import sys


def fields(b):
    i, n = 0, len(b)
    def var():
        nonlocal i
        v = s = 0
        while True:
            c = b[i]
            i += 1
            v |= (c & 127) << s
            if c < 128:
                return v
            s += 7
    while i < n:
        k = var()
        t = k & 7
        if t == 0:
            yield k >> 3, var()
        elif t == 2:
            m = var()
            yield k >> 3, b[i:i + m]
            i += m
        else:
            m = 8 if t == 1 else 4
            yield k >> 3, b[i:i + m]
            i += m


def signed(v):
    return v - (1 << 64) if v >> 63 else v


def event(b):
    d = dict(fields(b))
    return signed(d[1]) if 1 in d else "", d.get(2, "")


for name in sys.argv[1:]:
    for k, entity in fields(memoryview(open(name, "rb").read())):
        if k == 1:
            print("header", bytes(entity).hex(), file=sys.stderr)
        if k != 2:
            continue
        for k, u in fields(entity):
            if k != 3:
                continue
            trip, stops = {}, []
            for k, v in fields(u):
                if k == 1:
                    trip = dict(fields(v))
                elif k == 2:
                    s = dict(fields(v))
                    a, d = event(s.get(2, b"")), event(s.get(3, b""))
                    stops.append(f"{s.get(1, '')},{bytes(s.get(4, b'')).decode()},{a[0]},{d[0]},{a[1]},{d[1]},{s.get(5, 0)}")
            print(bytes(trip.get(1, b"")).decode(), bytes(trip.get(3, b"")).decode(), trip.get(4, 0), ";".join(stops), sep="\t")
