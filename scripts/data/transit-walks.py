#!/usr/bin/env python3
"""Asks Valhalla for the walks between stops that the last timetable import lacked.

    transit-walks.py WALKS WANTED --url http://localhost:8002 [--minutes 20] [--parallel 2]

The import (our MOTIS, transit-motis/nigiri.walks.patch) links stops of different places with
the walks in WALKS and writes the pairs it lacks to WANTED. This adds them to WALKS for the
next import, and with the time left asks again for the oldest ones (REFRESH_DAYS): paths and
bridges change. A pair without a way is kept as 0 s, so nobody asks for it every day, only
after RETRY_DAYS: Valhalla says the same of places outside its map, and a country's timetables
may come before its streets.
docs/data-sources/transit.md#walks-between-stops

WALKS has one line per pair: "lat lng lat lng seconds day", positions in 1e-5 degrees, the
day in days since 1970. A walk is taken as equally long both ways.

Exits 0 also when Valhalla doesn't answer: the walks known so far stay, the rest comes with a
later run.
"""

import argparse
import collections
import concurrent.futures
import http.client
import json
import math
import os
import sys
import threading
import time
import urllib.parse

# as apps/transit walks (TRANSIT_WALK_SPEED) and nigiri.walks.patch expects
SPEED = 1.2
REFRESH_DAYS = 90
RETRY_DAYS = 7
# Valhalla's limit for pedestrian matrices is 100 pairs
MAX_TARGETS = 50
# that many requests in a row without an answer: Valhalla is down or refuses us
MAX_FAILURES = 10
# Valhalla's errors that are about the places: no street near one (171), or no way (170, 442)
NO_WAY = {170, 171, 442}


def read_known(path):
    known = {}
    try:
        with open(path, encoding="ascii") as f:
            for line in f:
                v = [int(x) for x in line.split()]
                known[tuple(v[:4])] = (v[4], v[5])
    except FileNotFoundError:
        pass
    return known


def write_known(path, known):
    with open(path + ".part", "w", encoding="ascii") as f:
        for pair, (seconds, day) in sorted(known.items()):
            print(*pair, seconds, day, file=f)
    os.replace(path + ".part", path)


def by_source(pairs):
    """Few requests: each pair goes with the one of its two stops that has more pairs."""
    count = collections.Counter(p for a in pairs for p in (a[:2], a[2:]))
    groups = collections.defaultdict(list)
    for pair in pairs:
        a, b = pair[:2], pair[2:]
        source, target = (a, b) if count[a] >= count[b] else (b, a)
        groups[source].append((target, pair))
    for source, targets in groups.items():
        for i in range(0, len(targets), MAX_TARGETS):
            yield source, targets[i : i + MAX_TARGETS]


def straight_s(a, b):
    lat = math.radians((a[0] + b[0]) / 2e5)
    return math.hypot(a[0] - b[0], (a[1] - b[1]) * math.cos(lat)) * 1.1132 / SPEED


class Valhalla:
    def __init__(self, url, timeout=20):
        self.url = urllib.parse.urlsplit(url.rstrip("/"))
        self.timeout = timeout
        self.local = threading.local()

    def post(self, body):
        """(status, answer). One connection per thread, opened again when it was closed."""
        c = getattr(self.local, "connection", None)
        if c is None:
            kind = http.client.HTTPSConnection if self.url.scheme == "https" else http.client.HTTPConnection
            c = self.local.connection = kind(self.url.netloc, timeout=self.timeout)
        try:
            c.request("POST", self.url.path + "/sources_to_targets", json.dumps(body),
                      {"Content-Type": "application/json", "User-Agent": "OpenWebMap-data-scripts"})
            r = c.getresponse()
            return r.status, json.loads(r.read())
        except Exception:
            c.close()
            raise

    def walks(self, source, targets):
        """Seconds per target, 0: no way."""
        at = lambda p: {"lat": p[0] / 1e5, "lon": p[1] / 1e5}
        status, answer = self.post({
            "sources": [at(source)],
            "targets": [at(t) for t in targets],
            "costing": "pedestrian",
            "costing_options": {"pedestrian": {"walking_speed": SPEED * 3.6}},
        })
        if status == 400 and answer.get("error_code") in NO_WAY:
            # one place without a way fails the whole request: the source itself, or a target
            if len(targets) == 1 or self.walks(source, [source]) == [0]:
                return [0] * len(targets)
            return [self.walks(source, [t])[0] for t in targets]
        if status != 200:
            raise OSError(f"HTTP {status}: {str(answer)[:200]}")
        # a stop is placed on the nearest street, and the way to that street isn't counted
        return [0 if x["time"] is None else max(math.ceil(x["time"]), math.ceil(straight_s(source, t)), 1)
                for x, t in zip(answer["sources_to_targets"][0], targets, strict=True)]


def ask(valhalla, pairs, known, today, until, parallel):
    """Asks for `pairs` until the time is up. Returns how many were answered."""
    requests = by_source(pairs)
    lock = threading.Lock()
    failures = done = 0
    last = None

    def work():
        nonlocal failures, done, last
        while time.monotonic() < until and failures < MAX_FAILURES:
            with lock:
                r = next(requests, None)
            if r is None:
                return
            source, targets = r
            try:
                seconds = valhalla.walks(source, [t for t, _ in targets])
            except (OSError, http.client.HTTPException, ValueError, KeyError) as e:
                with lock:
                    failures += 1
                    last = e
                time.sleep(1)
                continue
            with lock:
                failures = 0
                done += len(targets)
                for (_, pair), s in zip(targets, seconds):
                    known[pair] = (s, today)

    with concurrent.futures.ThreadPoolExecutor(parallel) as pool:
        for f in [pool.submit(work) for _ in range(parallel)]:
            f.result()
    if failures >= MAX_FAILURES:
        print(f"    Valhalla doesn't answer ({last!r}): the rest with a later run", file=sys.stderr)
    return done


def main():
    p = argparse.ArgumentParser()
    p.add_argument("walks")
    p.add_argument("wanted")
    p.add_argument("--url", required=True)
    p.add_argument("--minutes", type=float, default=20)
    p.add_argument("--parallel", type=int, default=2)
    a = p.parse_args()
    until = time.monotonic() + a.minutes * 60
    today = int(time.time() // 86400)
    known = read_known(a.walks)
    with open(a.wanted, encoding="ascii") as f:
        wanted = [w for w in (tuple(int(x) for x in line.split()) for line in f) if w not in known]
    valhalla = Valhalla(a.url)
    new = ask(valhalla, wanted, known, today, until, a.parallel)
    no_way = [pair for pair, (s, day) in known.items() if s == 0 and day <= today - RETRY_DAYS]
    old = sorted((day, pair) for pair, (s, day) in known.items() if s and day <= today - REFRESH_DAYS)
    # (a day's share, so that they don't all come due on one day again)
    share = [pair for _, pair in old[: max(1000, len(known) // 30)]]
    again = ask(valhalla, no_way + share, known, today, until, a.parallel)
    if new or again:
        write_known(a.walks, known)
    print(f"    walks between stops: {new} of {len(wanted)} new ones, {again} asked again, {len(known)} known")


if __name__ == "__main__":
    main()
