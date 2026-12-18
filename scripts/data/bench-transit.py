#!/usr/bin/env python3
"""Benchmark and result check for public transport (docs/data-sources/transit.md#memory).

  scripts/data/bench-transit.py run http://localhost:8080/api/transit OUT_DIR [PASSES] [DATA_DIR]
      The gateway (plans via the transit service, the rest from MOTIS). MOTIS alone
      (:8095/api) only answers plans when it has its own street graph (TRANSIT_STREET_GRAPH=1).
      Saves one response per query to OUT_DIR (for `compare`) and times every query
      PASSES more times (default 3). Prints p50/p95 per query kind. Fails (exit 1) on a
      non-200 answer or an empty result.
      Departure time: 07:30 Berlin time on the first Wednesday at least 3 days after the
      timetable starts (DATA_DIR/timetable_metrics.json, e.g. data/transit/live), so runs on
      the same data use the same time; without DATA_DIR the next Wednesday from today.
  scripts/data/bench-transit.py direct [--per-feed N] [--raptor] MOTIS_API OUT_DIR DATA_DIR TAG=FEED …
      Straight to MOTIS (e.g. http://localhost:8095/api), for comparing two imports of the
      same feeds: plans between stops (stop ids, no street legs, so no transit service or
      Valhalla needed), the trips of their itineraries and departures. The stops are drawn
      from each feed's stops.txt (FEED: the .gtfs.zip or an unpacked folder; TAG: its dataset
      name in the MOTIS config) with a fixed seed: N plans and N departures per feed (default
      40), plus 5 plans for each pair of feeds.
      --raptor also exercises both directions with 0, 1 and 2 via stops for RAPTOR and PONG,
      plus one-to-all (the CPU scratch-space patch in transit-motis/).
      Saves and times one response per query like `run`.
  scripts/data/bench-transit.py pad OUT_DIR [--stops 700000] [--first-day YYYY-MM-DD]
      Generate a separate GTFS dataset of disconnected lines for an isolated import.
      Each trip serves 100 distinct stops. Choose a window that overlaps the real feed.
  scripts/data/bench-transit.py load [--profile pong|direct|mixed] [--clients 4] [--details FILE] MOTIS_API OUT_FILE DATA_DIR TAG=FEED
      Run the --raptor queries for one real feed concurrently. Saves ordered response
      digests, excluding debugOutput, for comparison with cmp. Use a private server.
      --details saves each request path, timing, itinerary digests and debugOutput
      separately to distinguish changed journeys from a different page cursor.
  scripts/data/bench-transit.py compare [--ignore-source] DIR_A DIR_B
      Compares two runs (same files, same departure time); only `debugOutput` (timings)
      may differ. --ignore-source: also each leg's and stop time's `source` (the GTFS file
      and lines a trip was read from, a debug field no client reads), for two imports of
      the same feeds from different paths or with rows left out.

Results only compare between servers with the same data and without realtime/GBFS
(their updates change answers from minute to minute): use a copy of the data with the
`rt:` lists removed from its config.yml, and a transit service on a frozen sharing snapshot
(TRANSIT_GBFS_SNAPSHOT, apps/transit/scripts/gbfs-snapshot.ts --save).
"""

import argparse
import concurrent.futures
import csv
import datetime as dt
import hashlib
import http.client
import io
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import random
import statistics
import urllib.request
import zipfile
import zoneinfo
from pathlib import Path

# plans that may legitimately find nothing (the 15 min walk reaches no stop; the
# plan-long-village query covers the same start with 45 min)
MAY_BE_EMPTY = {"plan-village-tempelhof", "quick-village-tempelhof"}
PAIRS = {
    "berlin-hamburg": ("52.5251,13.3694", "53.5527,10.0067"),
    "ams-utrecht": ("52.3791,4.9003", "52.0894,5.1101"),
    "koeln-bonn": ("50.9430,6.9583", "50.7320,7.0966"),
    "bxl-lux": ("50.8357,4.3365", "49.6000,6.1335"),
    "lux-bus-kirchberg": ("49.6000,6.1335", "49.6280,6.1630"),
    "berlin-bus-local": ("52.4870,13.4250", "52.4560,13.3840"),
    "muenchen-augsburg": ("48.1402,11.5600", "48.3655,10.8856"),
    "berlin-muenchen": ("52.5251,13.3694", "48.1402,11.5600"),
    "ams-koeln": ("52.3791,4.9003", "50.9430,6.9583"),
    "lux-koeln": ("49.6000,6.1335", "50.9430,6.9583"),
    "hamburg-bremen": ("53.5527,10.0067", "53.0831,8.8133"),
    "essen-dortmund": ("51.4513,7.0138", "51.5178,7.4593"),
    "aachen-ams": ("50.7678,6.0915", "52.3791,4.9003"),
    "freiburg-konstanz": ("47.9977,7.8412", "47.6589,9.1774"),
    "dresden-leipzig": ("51.0405,13.7320", "51.3455,12.3820"),
    "rotterdam-denhaag": ("51.9244,4.4690", "52.0802,4.3249"),
    "groningen-zwolle": ("53.2105,6.5642", "52.5050,6.0910"),
    "stuttgart-local": ("48.7840,9.1820", "48.7480,9.1060"),
    "village-tempelhof": ("52.4730,13.4030", "52.5219,13.4132"),
    "rural-eifel": ("50.3960,6.6280", "50.7320,7.0966"),
}
STOPS = {
    "ams-centraal": "52.3791,4.9003",
    "berlin-alex": "52.5219,13.4132",
    "koeln-hbf": "50.9430,6.9583",
    "lux-gare": "49.6000,6.1335",
    "muenchen-hbf": "48.1402,11.5600",
    "utrecht": "52.0894,5.1101",
    "village": "50.3897,6.6316",  # Blankenheim Ahrmühle (Eifel)
}


def departure(data_dir):
    """07:30 Berlin time on a Wednesday inside the timetable, as UTC ISO string."""
    if data_dir:
        metrics = json.load(open(os.path.join(data_dir, "timetable_metrics.json")))
        first = max(dt.date.fromisoformat(m["firstDay"]) for m in metrics)
        last = min(dt.date.fromisoformat(m["lastDay"]) for m in metrics)
        day = first + dt.timedelta(days=3)
    else:
        last = None
        day = dt.date.today() + dt.timedelta(days=1)
    day += dt.timedelta(days=(2 - day.weekday()) % 7)  # Wednesday
    if last is not None and day > last:
        sys.exit(f"timetable ends {last}: no Wednesday to benchmark")
    t = dt.datetime.combine(day, dt.time(7, 30), zoneinfo.ZoneInfo("Europe/Berlin"))
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def plan(base, a, b, t, long=False, quick=False):
    """The app's request (apps/web/src/transit/motis.ts planUrl)."""
    walk = "2700" if long else "900"
    q = dict(fromPlace=a, toPlace=b, arriveBy="false", maxPreTransitTime=walk,
             maxPostTransitTime=walk, directModes="WALK", maxDirectTime="3600", language="en",
             numItineraries="1" if quick else "5", searchWindow="1800" if quick else "3600",
             detailedTransfers="false", joinInterlinedLegs="false", time=t)
    return f"{base}/v6/plan?{urllib.parse.urlencode(q)}"


def queries(base, t):
    qs = {}
    for k, (a, b) in PAIRS.items():
        qs[f"plan-{k}"] = plan(base, a, b, t)
        qs[f"quick-{k}"] = plan(base, a, b, t, quick=True)
    qs["plan-long-village"] = plan(base, "52.4730,13.4030", "52.5219,13.4132", t, long=True)
    for k, c in STOPS.items():
        q = dict(center=c, radius="150", n="12", language="en", time=t)
        qs[f"stop-{k}"] = f"{base}/v6/stoptimes?{urllib.parse.urlencode(q)}"
    qs["mapstops-berlin"] = f"{base}/v6/map/stops?min=52.50,13.36&max=52.54,13.44"
    return qs


def get(url):
    """(seconds, HTTP status or 0 for no answer, body)"""
    t = time.perf_counter()
    try:
        with urllib.request.urlopen(url, timeout=120) as r:
            body, status = r.read(), r.status
    except urllib.error.HTTPError as e:
        body, status = e.read(), e.code
    except (OSError, http.client.HTTPException) as e:
        # A server at its memory limit can close a socket mid-response.
        body, status = str(e).encode(), 0
    return time.perf_counter() - t, status, body


def problem(key, status, body):
    """Why this answer doesn't count, or None."""
    if status != 200:
        return f"HTTP {status}"
    try:
        j = json.loads(body)
    except ValueError:
        return "no JSON"
    if key.startswith(("plan-", "quick-")):
        if not j.get("itineraries") and key not in MAY_BE_EMPTY:
            return "no itineraries"
    elif key.startswith("stop-"):
        if not j.get("stopTimes"):
            return "no stop times"
    elif key == "trip":
        if not j.get("legs"):
            return "no legs"
    elif not j:
        return "empty"
    return None


def pct(xs, p):
    xs = sorted(xs)
    return xs[max(0, min(len(xs) - 1, round(p / 100 * (len(xs) - 1))))]


def run(base, out, passes, data_dir=None):
    os.makedirs(out, exist_ok=True)
    base = base.rstrip("/")
    t = departure(data_dir)
    print("departure", t)
    qs = queries(base, t)
    failures = []

    def fetch(k, u):
        _, status, body = get(u)
        open(os.path.join(out, f"{k}.json"), "wb").write(body)
        if why := problem(k, status, body):
            failures.append(f"{k}: {why}")

    for k, u in qs.items():
        fetch(k, u)
    try:  # a trip from the first itinerary
        j = json.load(open(os.path.join(out, "plan-berlin-hamburg.json")))
        tid = next(leg["tripId"] for leg in j["itineraries"][0]["legs"] if leg.get("tripId"))
        qs["trip"] = f"{base}/v6/trip?{urllib.parse.urlencode(dict(tripId=tid, language='en'))}"
        fetch("trip", qs["trip"])
    except (KeyError, IndexError, StopIteration, ValueError) as e:
        failures.append(f"trip: no trip id ({e!r})")
    times = {}
    for _ in range(passes):
        for k, u in qs.items():
            secs, status, _ = get(u)
            times.setdefault(k, []).append(secs)
            if status != 200:
                failures.append(f"{k}: HTTP {status} on a repeat")
    json.dump({"departure": t, "times": times}, open(os.path.join(out, "_times.json"), "w"),
              indent=1)
    for kind in ("plan-", "quick-", "stop-", "trip", "mapstops"):
        xs = [x for k, v in times.items() if k.startswith(kind) for x in v]
        if xs:
            print(f"{kind:9} n={len(xs):3} p50={pct(xs, 50) * 1000:7.1f} ms"
                  f"  p95={pct(xs, 95) * 1000:7.1f} ms  max={max(xs) * 1000:7.1f} ms")
    for f in failures:
        print("FAIL", f)
    return not failures


def feed_stations(path):
    """Stop ids of a feed's stations (stops without a parent), sorted."""
    if os.path.isdir(path):
        raw = open(os.path.join(path, "stops.txt"), encoding="utf-8-sig", newline="").read()
    else:
        with zipfile.ZipFile(path) as z:
            raw = z.read("stops.txt").decode("utf-8-sig")
    rows = csv.DictReader(io.StringIO(raw))
    return sorted(r["stop_id"] for r in rows
                  if r.get("location_type", "0") in ("", "0", "1") and not r.get("parent_station"))


def raptor_queries(base, t, tag, ids):
    """Alternate the number of via stops and the search direction on one timetable."""
    for i in range(0, min(len(ids), 16) - 3, 4):
        a, b, via, via2 = ids[i:i + 4]
        for arrive in ("false", "true"):
            label = f"{tag}-{i}-{arrive}"
            q = dict(one=a, time=t, maxTravelTime=30, arriveBy=arrive)
            # Hike discovery uses the v1 response format.
            yield f"all-{label}", f"{base}/v1/one-to-all?{urllib.parse.urlencode(q)}"
            for algo in ("RAPTOR", "PONG"):
                for n, stops in enumerate([[], [via], [via, via2]]):
                    q = dict(fromPlace=a, toPlace=b, time=t, numItineraries="3",
                             searchWindow="1800", detailedTransfers="false", language="en",
                             arriveBy=arrive, algorithm=algo)
                    if stops:
                        q["via"] = ",".join(stops)
                        if i >= 8:
                            q["viaMinimumStay"] = "5" if n == 1 else "5,0"
                    key = f"plan-{algo}-{label}-{n}"
                    yield key, f"{base}/v6/plan?{urllib.parse.urlencode(q)}"


def algorithm_error(key, result):
    # PONG can fall back to RAPTOR. Check the algorithm that actually answered.
    if key.startswith(("plan-RAPTOR-", "plan-PONG-")):
        algo = key.split("-")[1]
        actual = result.get("debugOutput", {}).get("algorithm")
        if actual != {"RAPTOR": 0, "PONG": 1}[algo]:
            return f"{key}: expected {algo}, got algorithm {actual}"


def pad(out, stops, first_day):
    """Increase location count without adding edges to the real network."""
    if stops < 100 or stops > 8_000_000 or stops % 100:
        sys.exit("--stops must be a multiple of 100 between 100 and 8000000")
    # More than a year so that the usual 60-day import fits inside the calendar.
    last_day = first_day + dt.timedelta(days=456)
    if out.exists():
        sys.exit(f"choose a new GTFS directory, {out} already exists")
    out.mkdir(parents=True)
    (out / "agency.txt").write_text(
        "agency_id,agency_name,agency_url,agency_timezone\n1,Padding,https://example.org,Etc/UTC\n")
    (out / "calendar.txt").write_text(
        "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
        f"1,1,1,1,1,1,1,1,{first_day:%Y%m%d},{last_day:%Y%m%d}\n")
    with ((out / "stops.txt").open("w") as places, (out / "routes.txt").open("w") as routes,
          (out / "trips.txt").open("w") as trips, (out / "stop_times.txt").open("w") as times):
        places.write("stop_id,stop_name,stop_lat,stop_lon\n")
        routes.write("route_id,agency_id,route_short_name,route_type\n")
        trips.write("route_id,service_id,trip_id,trip_headsign\n")
        times.write("trip_id,arrival_time,departure_time,stop_id,stop_sequence\n")
        for trip in range(stops // 100):
            routes.write(f"{trip},1,R{trip},3\n")
            trips.write(f"{trip},1,T{trip},S{trip * 100 + 99}\n")
            for j in range(100):
                i = trip * 100 + j
                places.write(f"S{i},Padding {i},{i // 1000 / 100:.2f},{-36 + (i % 1000) / 100:.2f}\n")
                t = f"{6 + j // 30:02d}:{(j * 2) % 60:02d}:00"
                times.write(f"T{trip},{t},{t},S{i},{j}\n")


def load(base, out, data_dir, feed, clients, profile, details=None):
    if clients < 1:
        sys.exit("--clients must be positive")
    if out.exists():
        sys.exit(f"choose a new output file, {out} already exists")
    if details and (details.exists() or details.resolve() == out.resolve()):
        sys.exit("choose a new, separate --details file")
    if "=" not in feed:
        sys.exit("expected TAG=FEED")
    tag, path = feed.split("=", 1)
    stations = feed_stations(path)
    if len(stations) < 16:
        sys.exit("load needs at least 16 stations")
    # Match the first feed of "direct --raptor" with the default 40 plans.
    sample = random.Random(20261210).sample(stations, min(80, len(stations)))
    ids = [f"{tag}_{s}" for s in sample]
    qs = list(raptor_queries(base.rstrip("/"), departure(data_dir), tag, ids))
    if profile == "direct":
        qs = [q for q in qs if q[0].endswith("-0") or q[0].startswith("all-")]
    elif profile == "pong":
        qs = [q for q in qs if q[0].startswith("plan-PONG-") and q[0].endswith("-0")] * 4

    def digest(value):
        data = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        return hashlib.sha256(data.encode()).hexdigest()

    def one(query):
        key, url = query
        seconds, status, body = get(url)
        if not status:
            sys.exit(f"{key}: no response from MOTIS ({body[:200].decode(errors='replace')})")
        if status != 200:
            sys.exit(f"{key}: HTTP {status}")
        try:
            result = json.loads(body)
        except ValueError:
            sys.exit(f"{key}: invalid JSON response")
        if failure := algorithm_error(key, result):
            sys.exit(failure)
        debug = result.pop("debugOutput", None) if isinstance(result, dict) else None
        ms = seconds * 1000
        detail = None
        if details:
            parts = urllib.parse.urlsplit(url)
            detail = dict(key=key, request=parts.path + "?" + parts.query, ms=ms, debugOutput=debug)
            if key.startswith("plan-"):
                detail["itineraries"] = [digest(it) for it in result["itineraries"]]
                detail["previous"] = result.get("previousPageCursor")
                detail["next"] = result.get("nextPageCursor")
        return key, ms, digest(result), detail

    start = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=clients) as workers:
        rows = list(workers.map(one, qs))
    elapsed = time.monotonic() - start
    with out.open("x") as f:
        json.dump([[key, digest] for key, _, digest, _ in rows], f)
    if details:
        with details.open("x") as f:
            json.dump([detail for _, _, _, detail in rows], f, indent=2)
    xs = [ms for _, ms, _, _ in rows]
    print(f"{profile} {clients} clients: {len(xs)} responses p50={statistics.median(xs):.1f}"
          f" p95={pct(xs, 95):.1f} max={max(xs):.1f} ms total={elapsed:.2f}s")


def direct(base, out, data_dir, feeds, per_feed=40, raptor=False):
    os.makedirs(out, exist_ok=True)
    base = base.rstrip("/")
    t = departure(data_dir)
    print("departure", t)
    rnd = random.Random(20261210)
    picked = {}
    for spec in feeds:
        tag, path = spec.split("=", 1)
        stations = feed_stations(path)
        picked[tag] = [f"{tag}_{s}" for s in rnd.sample(stations, min(2 * per_feed, len(stations)))]
    qs = {}
    for tag, ids in picked.items():
        for i in range(0, len(ids) - 1, 2):
            q = dict(fromPlace=ids[i], toPlace=ids[i + 1], time=t, numItineraries="5",
                     searchWindow="3600", detailedTransfers="false", language="en")
            qs[f"plan-{tag}-{i // 2:02d}"] = f"{base}/v6/plan?{urllib.parse.urlencode(q)}"
        for i, s in enumerate(ids[:per_feed]):
            q = dict(stopId=s, time=t, n="20", language="en")
            qs[f"stop-{tag}-{i:02d}"] = f"{base}/v6/stoptimes?{urllib.parse.urlencode(q)}"
        if raptor:
            qs.update(raptor_queries(base, t, tag, ids))
    if raptor and not any(k.startswith("all-") for k in qs):
        sys.exit("--raptor needs at least four stations in a feed and --per-feed >= 2")
    tags = sorted(picked)
    for a in tags:  # across feeds (cross-border trips, merged duplicates)
        for b in tags:
            if a != b:
                for i in range(min(5, len(picked[a]), len(picked[b]))):
                    q = dict(fromPlace=picked[a][i], toPlace=picked[b][i], time=t,
                             numItineraries="5", searchWindow="3600",
                             detailedTransfers="false", language="en")
                    qs[f"plan-{a}-{b}-{i}"] = f"{base}/v6/plan?{urllib.parse.urlencode(q)}"
    times, failures, found = {}, [], 0
    for k, u in qs.items():
        secs, status, body = get(u)
        times[k] = [secs]
        open(os.path.join(out, f"{k}.json"), "wb").write(body)
        if status != 200:
            failures.append(f"{k}: HTTP {status}")
            continue
        j = json.loads(body)
        if raptor and (failure := algorithm_error(k, j)):
            failures.append(failure)
        if k.startswith("plan-") and j.get("itineraries"):
            found += 1
            tid = next((leg["tripId"] for leg in j["itineraries"][0]["legs"]
                        if leg.get("tripId")), None)
            if tid:
                tu = f"{base}/v6/trip?{urllib.parse.urlencode(dict(tripId=tid, language='en'))}"
                secs, status, body = get(tu)
                times[f"trip-{k}"] = [secs]
                open(os.path.join(out, f"trip-{k}.json"), "wb").write(body)
                if status != 200:
                    failures.append(f"trip-{k}: HTTP {status}")
    json.dump({"departure": t, "times": times}, open(os.path.join(out, "_times.json"), "w"),
              indent=1)
    n_plans = sum(k.startswith("plan-") for k in qs)
    print(f"{len(times)} answers: {found} of {n_plans} plans with itineraries")
    for kind in ("plan-", "stop-", "trip-", "all-"):
        xs = [x for k, v in times.items() if k.startswith(kind) for x in v]
        if xs:
            print(f"{kind:9} n={len(xs):3} p50={pct(xs, 50) * 1000:7.1f} ms"
                  f"  p95={pct(xs, 95) * 1000:7.1f} ms  max={max(xs) * 1000:7.1f} ms")
    for f in failures:
        print("FAIL", f)
    return not failures and found > 0


def compare(a, b, ignore_source=False):
    def drop_source(j):
        if isinstance(j, dict):
            j.pop("source", None)
            for v in j.values():
                drop_source(v)
        elif isinstance(j, list):
            for v in j:
                drop_source(v)

    def norm(raw):
        try:
            j = json.loads(raw)
        except ValueError:
            return raw
        if isinstance(j, dict):
            j.pop("debugOutput", None)
        if ignore_source:
            drop_source(j)
        return j

    def departure_of(d):
        try:
            return json.load(open(os.path.join(d, "_times.json"))).get("departure")
        except (OSError, ValueError, AttributeError):
            return None

    same = diff = 0
    if departure_of(a) != departure_of(b):
        print(f"DIFF departure time: {departure_of(a)} vs {departure_of(b)}")
        diff += 1
    names = {f for d in (a, b) for f in os.listdir(d) if not f.startswith("_")}
    for f in sorted(names):
        pa, pb = os.path.join(a, f), os.path.join(b, f)
        if not (os.path.exists(pa) and os.path.exists(pb)):
            print("DIFF", f, "only in", a if os.path.exists(pa) else b)
            diff += 1
            continue
        ra = norm(open(pa, "rb").read())
        rb = norm(open(pb, "rb").read())
        if ra == rb:
            same += 1
        else:
            diff += 1
            print("DIFF", f)
    print(f"identical {same}, different {diff}")
    return diff == 0


if __name__ == "__main__":
    if 4 <= len(sys.argv) <= 6 and sys.argv[1] == "run":
        ok = run(sys.argv[2], sys.argv[3], int(sys.argv[4]) if len(sys.argv) > 4 else 3,
                 sys.argv[5] if len(sys.argv) > 5 else None)
        sys.exit(0 if ok else 1)
    elif sys.argv[1:2] == ["direct"]:
        parser = argparse.ArgumentParser(prog=f"{sys.argv[0]} direct")
        parser.add_argument("--per-feed", type=int, default=40)
        parser.add_argument("--raptor", action="store_true")
        parser.add_argument("base")
        parser.add_argument("out")
        parser.add_argument("data_dir")
        parser.add_argument("feeds", nargs="+", metavar="TAG=FEED")
        sys.exit(0 if direct(**vars(parser.parse_args(sys.argv[2:]))) else 1)
    elif sys.argv[1:2] == ["pad"]:
        parser = argparse.ArgumentParser(prog=f"{sys.argv[0]} pad")
        parser.add_argument("out", type=Path)
        parser.add_argument("--stops", type=int, default=700_000)
        parser.add_argument("--first-day", type=dt.date.fromisoformat, default="2026-10-01")
        pad(**vars(parser.parse_args(sys.argv[2:])))
    elif sys.argv[1:2] == ["load"]:
        parser = argparse.ArgumentParser(prog=f"{sys.argv[0]} load")
        parser.add_argument("--clients", type=int, default=4)
        parser.add_argument("--details", type=Path)
        parser.add_argument("--profile", choices=["pong", "direct", "mixed"], default="mixed")
        parser.add_argument("base")
        parser.add_argument("out", type=Path)
        parser.add_argument("data_dir")
        parser.add_argument("feed", metavar="TAG=FEED")
        load(**vars(parser.parse_args(sys.argv[2:])))
    elif len(sys.argv) == 4 and sys.argv[1] == "compare":
        sys.exit(0 if compare(sys.argv[2], sys.argv[3]) else 1)
    elif len(sys.argv) == 5 and sys.argv[1:3] == ["compare", "--ignore-source"]:
        sys.exit(0 if compare(sys.argv[3], sys.argv[4], ignore_source=True) else 1)
    else:
        print(__doc__)
        sys.exit(2)
