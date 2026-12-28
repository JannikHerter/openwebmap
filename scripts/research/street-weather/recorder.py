#!/usr/bin/env python3
"""Records what can't be fetched later: road weather stations and the forecasts known at the time.

  recorder.py <folder>          runs until stopped, looks every 15 minutes
  recorder.py <folder> --once   one round, then exits (for a scheduled job)

Everything goes into one SQLite file per UTC day and kind, in <folder>:
  de-<day>.sqlite   raw(name, modified, body)        DWD's BUFR reports, unchanged, zlib
  fi-<day>.sqlite   snap(at, body)                   Digitraffic, [[station, sensor, time, value]…]
                    history(station, at, body)       fetched after a gap (the server keeps 24 h)
                    forecast(at, body)               the road authority's own road forecast
  nwp-<day>.sqlite  field(model, run, name, step, published, body)
                    float32 at `points` (nearest cell), zlib; NaN = no value
                    points(model, run, body)         [[id, lat, lon, cell, cell lat, cell lon]…]

A row is there completely or not at all, and what is there is never fetched again, so it can be
killed at any time. After a pause it fetches what the servers still have: about 48 h of German
reports, 24 h of Finnish ones and of forecasts.

Sources: DWD open data (CC BY 4.0), Digitraffic / Fintraffic (CC BY 4.0).
"""

import contextlib
import fcntl
import functools
import http.client
import json
import re
import shutil
import sqlite3
import sys
import threading
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import quote, unquote

import eccodes as ec
import numpy as np

UTC = timezone.utc
AGENT = "road-weather-research/1.0"
DWD = "opendata.dwd.de"
ROADS = "/weather/weather_reports/road_weather_stations/"
NWP = "/weather/nwp/v1/m/"
FIN = "tie.digitraffic.fi"
ROUND_S = 900
MAX_BYTES = 8 * 2**30
MIN_FREE = 25 * 2**30

FIELDS = {
    "icon-d2": ["T_2M", "TD_2M", "U_10M", "V_10M", "TOT_PREC", "SNOW_GSP", "ASWDIR_S",
                "ASWDIFD_S", "ATHB_S", "T_G", "CLCT", "H_SNOW"],
}
FIELDS["icon-eu"] = [*FIELDS["icon-d2"], "SNOW_CON"]
# Run hour -> last forecast hour kept. Short runs give the weather up to "now" that a road model
# starts from, long ones the forecast that is judged.
RUNS = {
    "icon-d2": {0: 12, 6: 48, 12: 12, 18: 48},
    "icon-eu": {6: 30, 18: 30},
}
# Finnish sensors worth keeping: air, dew point, road, ground, freezing point, rain, state, water,
# ice and snow amounts, salt, friction, wind, sun.
FI_SENSORS = re.compile(
    r"^(ILMA|TIE_\d|MAA_\d|KASTEPISTE|ILMAN_KOSTEUS|JÄÄTYMISPISTE_\d|SADE|SADESUMMA|"
    r"SADE_INTENSITEETTI|SATEEN_OLOMUOTO_PWDXX|KELI_\d|TIENPINNAN_TILA_(OPT)?\d|"
    r"VAROITUS_\d|KOSTEUDEN_MÄÄRÄ_\d|SUOLAN_MÄÄRÄ_\d|SUOLAN_VÄKEVYYS_\d|VEDEN_MÄÄRÄ\d|"
    r"LUMEN_MÄÄRÄ\d|JÄÄN_MÄÄRÄ\d|KITKA\d.*|KESKITUULI|VALOISAA|AURINKOUP|TIEN_LÄMPÖTILA_.*|"
    r"LUMEN_SYVYYS.*)$"
)


def log(*parts):
    print(datetime.now(UTC).strftime("%m-%d %H:%M:%S"), *parts, flush=True)


class Web:
    """One connection per host and thread."""

    def __init__(self):
        self.local = threading.local()
        self.bytes = 0

    def get(self, host, path, headers=None):
        error = None
        connections = self.local.__dict__
        for attempt in range(4):
            if attempt:
                time.sleep(3 * 3**attempt)
            try:
                conn = connections.get(host)
                if conn is None:
                    conn = connections[host] = http.client.HTTPSConnection(host, timeout=60)
                conn.request("GET", path, headers={"User-Agent": AGENT, "Accept-Encoding": "gzip", **(headers or {})})
                answer = conn.getresponse()
                body = answer.read()
                self.bytes += len(body)
                if answer.status == 200:
                    if answer.getheader("Content-Encoding") == "gzip":
                        body = zlib.decompress(body, 31)
                    return body, answer.getheader("Last-Modified")
                if answer.status == 404:
                    return None, None
                error = f"HTTP {answer.status}"
                if answer.status == 429:
                    time.sleep(60)
            except (OSError, http.client.HTTPException, zlib.error) as problem:
                error = repr(problem)
                connections.pop(host, None)
        raise IOError(f"{host}{path}: {error}")

    def list(self, path, needed=False):
        body, _ = self.get(DWD, path)
        if body is None:
            body = b""
        rows = re.findall(r'<a href="([^"]+)">[^<]*</a>\s+(\d\d-\w{3}-\d{4} \d\d:\d\d:\d\d)', body.decode())
        if needed and not rows:
            raise IOError(f"nothing listed in {path}, has it moved?")
        return [(unquote(name), stamp) for name, stamp in rows if name != "../"]


@contextlib.contextmanager
def three_at_a_time():
    """The server can need seconds per file. When one fails for good, the waiting ones aren't tried."""
    pool = ThreadPoolExecutor(3)
    try:
        yield pool
    finally:
        pool.shutdown(cancel_futures=True)


class Store:
    def __init__(self, folder):
        self.folder = folder
        self.open = {}

    def db(self, kind, day):
        key = f"{kind}-{day}"
        if key not in self.open:
            db = sqlite3.connect(self.folder / f"{key}.sqlite", timeout=60)
            # After a power cut the last rows may be missing (they are fetched again), never broken.
            db.execute("pragma journal_mode=wal")
            db.execute("pragma synchronous=normal")
            db.executescript({
                "de": "create table if not exists raw(name text primary key, modified text, body blob) without rowid;",
                "fi": "create table if not exists snap(at text primary key, body blob);"
                      "create table if not exists history(station int, at text, body blob, primary key(station, at));"
                      "create table if not exists forecast(at text primary key, body blob);",
                "nwp": "create table if not exists field(model text, run text, name text, step int, published text,"
                       " body blob, primary key(model, run, name, step));"
                       "create table if not exists points(model text, run text, body blob, primary key(model, run));",
            }[kind])
            self.open[key] = db
        return self.open[key]

    def close(self):
        for db in self.open.values():
            db.close()
        self.open.clear()


def pack(value):
    return zlib.compress(json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode(), 9)


def unpack(body):
    return json.loads(zlib.decompress(body))


# --- German road weather stations -------------------------------------------------------------


def bufr_stations(body):
    """(id, lat, lon) of every station in a report file."""
    found = []
    at = 0
    while (at := body.find(b"BUFR", at)) >= 0:
        size = int.from_bytes(body[at + 4 : at + 7], "big")
        report = body[at : at + size]
        at += max(size, 4)
        if len(report) < size or not report.endswith(b"7777"):
            log("a cut-off german report")  # eccodes can crash on one
            continue
        message = ec.codes_new_from_message(report)
        try:
            ec.codes_set(message, "unpack", 1)
            for n in range(1, ec.codes_get(message, "numberOfSubsets") + 1):
                try:
                    lat = float(ec.codes_get_array(message, f"#{n}#latitude")[0])
                    lon = float(ec.codes_get_array(message, f"#{n}#longitude")[0])
                    name = ec.codes_get_array(message, f"#{n}#shortStationName")[0].strip()
                except ec.CodesInternalError:
                    continue
                if 40 < lat < 60 and 0 < lon < 20:
                    found.append((f"de:{name}", round(lat, 5), round(lon, 5)))
        finally:
            ec.codes_release(message)
    return found


def record_german(web, store, points):
    new = 0
    for folder, _ in web.list(ROADS, needed=True):
        if not re.fullmatch(r"[A-Z]{2}/", folder):
            continue
        missing = []
        for name, modified in web.list(ROADS + quote(folder)):
            stamp = re.search(r"-(\d{10})-", name)
            if not stamp or "LATEST" in name:
                continue
            when = datetime.strptime(stamp[1], "%y%m%d%H%M")
            db = store.db("de", when.strftime("%Y-%m-%d"))
            if db.execute("select 1 from raw where name=?", (name,)).fetchone():
                continue
            missing.append((db, name, modified))
        # after a pause there are thousands
        with three_at_a_time() as pool:
            bodies = pool.map(lambda row: web.get(DWD, ROADS + quote(folder + row[1]))[0], missing)
            for (db, name, modified), body in zip(missing, bodies):
                if body is None:
                    continue
                with db:
                    db.execute("insert or ignore into raw values(?,?,?)", (name, modified, zlib.compress(body, 9)))
                new += 1
    # Where the stations are, from what is stored and not from what is new: a restart brings nothing
    # new. Two offices can share a folder, and some offices' reports take turns, so the newest two of each,
    # and every twelfth older one for stations that report late.
    seen = {}
    for day in sorted(f.name[3:13] for f in store.folder.glob("de-*.sqlite"))[-2:]:
        for name, body in store.db("de", day).execute("select name, body from raw order by name"):
            seen.setdefault(re.sub(r"\d", "", name), {})[re.search(r"-(\d{10})-", name)[1]] = body
    for reports in seen.values():
        stamps = sorted(reports)
        for stamp in {*stamps[-2:], *stamps[::12]}:
            try:
                for name, lat, lon in bufr_stations(zlib.decompress(reports[stamp])):
                    points[f"{name}@{lat},{lon}"] = [name, lat, lon]
            except ec.CodesInternalError as problem:
                log("a german report of", stamp, "is unreadable:", problem)
    return new


# --- Finnish road weather stations ------------------------------------------------------------


def record_finnish(web, store, points, state):
    now = datetime.now(UTC)
    headers = {"Digitraffic-User": AGENT}
    if now.timestamp() - state.get("fi_static", 0) > 86400:
        body, _ = web.get(FIN, "/api/weather/v2/stations", headers)
        for station in json.loads(body)["features"]:
            lon, lat = station["geometry"]["coordinates"][:2]
            points[f"fi:{station['id']}"] = [f"fi:{station['id']}", round(lat, 5), round(lon, 5)]
        (store.folder / "fi-stations.json").write_bytes(body)
        for name in ("sensors", "forecast-sections-simple"):
            (store.folder / f"fi-{name}.json").write_bytes(web.get(FIN, f"/api/weather/v2/{name}", headers)[0])
        state["fi_static"] = now.timestamp()

    body, _ = web.get(FIN, "/api/weather/v2/stations/data", headers)
    rows = []
    sensors = {}
    for station in json.loads(body)["stations"]:
        for value in station["sensorValues"]:
            if FI_SENSORS.match(value["name"]):
                rows.append([station["id"], value["id"], value["measuredTime"], value["value"]])
                sensors[value["name"]] = value["id"]
    db = store.db("fi", now.strftime("%Y-%m-%d"))
    at = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    with db:
        db.execute("insert or replace into snap values(?,?)", (at, pack(rows)))
    if now.timestamp() - state.get("fi_forecast", 0) > 3 * 3600 - 60:
        body, _ = web.get(FIN, "/api/weather/v2/forecast-sections-simple/forecasts", headers)
        with db:
            db.execute("insert or replace into forecast values(?,?)", (at, zlib.compress(body, 9)))
        state["fi_forecast"] = now.timestamp()

    # After a pause: each station's last hours, one request a second.
    last = state.get("fi_last", 0)
    if now.timestamp() - last > 3600:
        since = max(datetime.fromtimestamp(last, UTC), now - timedelta(hours=23, minutes=50))
        wanted = [n for name, n in sensors.items() if re.match(
            r"^(ILMA|TIE_\d|KASTEPISTE|SADE_INTENSITEETTI|SATEEN_OLOMUOTO_PWDXX|KELI_1|TIENPINNAN_TILA_(OPT)?1|"
            r"JÄÄN_MÄÄRÄ1|VEDEN_MÄÄRÄ1|LUMEN_MÄÄRÄ1|KITKA1|JÄÄTYMISPISTE_1|KESKITUULI)$", name)]
        query = f"from={since:%Y-%m-%dT%H:%M:%SZ}&to={now:%Y-%m-%dT%H:%M:%SZ}"
        done = 0
        for station in sorted({row[0] for row in rows}):
            if db.execute("select 1 from history where station=? and at>?", (station, f"{now - timedelta(hours=1):%Y-%m-%dT%H:%M:%SZ}")).fetchone():
                continue
            body, _ = web.get(FIN, f"/api/weather/v2/stations/{station}/data/history?{query}", headers)
            answer = json.loads(body)["sensorValues"] if body else []
            values = [[v["id"], v["measuredTime"], v["value"]] for v in answer if v["id"] in wanted]
            with db:
                db.execute("insert or replace into history values(?,?,?)", (station, at, pack(values)))
            done += 1
            time.sleep(1)
        log("finnish history since", f"{since:%m-%d %H:%M}:", done, "stations")
    state["fi_last"] = now.timestamp()
    return len(rows)


# --- Forecasts --------------------------------------------------------------------------------


def grib_values(body):
    message = ec.codes_new_from_message(body)
    try:
        values = ec.codes_get_values(message)
        if ec.codes_get(message, "bitmapPresent"):
            values[values == ec.codes_get_double(message, "missingValue")] = np.nan
        return values
    finally:
        ec.codes_release(message)


@functools.cache
def grid_size(folder, model):
    return len(np.load(folder / f"grid-{model}.npz")["CLAT"])


def nearest_cells(web, folder, model, run, wanted):
    """The model's cell of each point. The grid hardly ever changes, so its centres are kept."""
    path = folder / f"grid-{model}.npz"
    first, _ = web.get(DWD, f"{NWP}{model}/p/T_2M/r/{quote(run)}/s/PT000H00M.grib2")
    if first is None:
        return None  # the server is just deleting this run
    first = grib_values(first)
    if path.exists() and grid_size(folder, model) != len(first):
        path.unlink()
        grid_size.cache_clear()
    if not path.exists():
        base = f"{NWP}{model}/p/"
        grid = {}
        for name in ("CLAT", "CLON", "HSURF"):
            runs = web.list(f"{base}{name}/r/")
            inner = f"{base}{name}/r/{quote(runs[-1][0])}"
            files = web.list(inner)
            while files and files[0][0].endswith("/"):
                inner += quote(files[0][0])
                files = web.list(inner)
            grid[name] = grib_values(web.get(DWD, inner + quote(files[0][0]))[0]).astype(np.float32)
        if len(grid["CLAT"]) != len(first):
            raise IOError(f"{model} {run} has another grid than the newest run")
        np.savez_compressed(path.with_suffix(".tmp.npz"), **grid)
        path.with_suffix(".tmp.npz").rename(path)
    grid = np.load(path)
    lat, lon, height = grid["CLAT"], grid["CLON"], grid["HSURF"]
    order = np.argsort(lat)
    from_south = lat[order]
    chosen = []
    for name, p_lat, p_lon in wanted:
        band = order[slice(*np.searchsorted(from_south, [p_lat - 0.1, p_lat + 0.1]))]
        away = (lat[band] - p_lat) ** 2 + ((lon[band] - p_lon) * np.cos(np.radians(p_lat))) ** 2
        if len(band) and away.min() < 0.1**2:
            cell = int(band[np.argmin(away)])
            chosen.append([name, p_lat, p_lon, cell, round(float(lat[cell]), 4), round(float(lon[cell]), 4),
                           round(float(height[cell]), 1)])
    return chosen


def record_forecasts(web, store, points, state, deadline):
    if not state.get("german_complete"):
        raise IOError("waiting for all German stations: a run keeps the points it starts with")
    new = 0
    for model, runs in RUNS.items():
        base = f"{NWP}{model}/p/"
        for folder, _ in web.list(f"{base}T_2M/r/", needed=True):
            run = folder.rstrip("/")
            when = datetime.strptime(run, "%Y-%m-%dT%H:%M").replace(tzinfo=UTC)
            if when.hour not in runs:
                continue
            db = store.db("nwp", when.strftime("%Y-%m-%d"))
            last_step = runs[when.hour]
            have = {(n, s) for n, s in db.execute("select name, step from field where model=? and run=?", (model, run))}
            if len(have) == len(FIELDS[model]) * (last_step + 1):
                continue
            row = db.execute("select body from points where model=? and run=?", (model, run)).fetchone()
            if row:
                chosen = unpack(row[0])
            else:
                chosen = nearest_cells(web, store.folder, model, run, list(points.values()))
                if chosen is None:
                    continue
                with db:
                    db.execute("insert into points values(?,?,?)", (model, run, pack(chosen)))
            cells = np.array([row[3] for row in chosen])
            for name in FIELDS[model]:
                if all((name, step) in have for step in range(last_step + 1)):
                    continue
                inner = f"{base}{name}/r/{quote(folder)}s/"
                files = dict(web.list(inner))
                steps = [step for step in range(last_step + 1)
                         if (name, step) not in have and f"PT{step:03d}H00M.grib2" in files]
                with three_at_a_time() as pool:
                    bodies = pool.map(lambda step: web.get(DWD, f"{inner}PT{step:03d}H00M.grib2"), steps)
                    for step, (body, modified) in zip(steps, bodies):
                        if body is None:
                            continue
                        values = grib_values(body)
                        if len(values) != grid_size(store.folder, model):
                            raise IOError(f"{model} {run} {name} has another grid than its cells were chosen from")
                        values = values[cells].astype("<f4")
                        published = parsedate_to_datetime(modified).strftime("%Y-%m-%dT%H:%M:%SZ") if modified else ""
                        with db:
                            db.execute("insert or replace into field values(?,?,?,?,?,?)",
                                       (model, run, name, step, published, zlib.compress(values.tobytes(), 9)))
                        new += 1
                # The stations come first: they get their round even while a run is being fetched.
                if time.monotonic() > deadline:
                    return new
    return new


# --- Rounds -----------------------------------------------------------------------------------


def full(folder, once):
    used = sum(f.stat().st_size for f in folder.iterdir() if f.is_file())
    if used > MAX_BYTES:
        return f"{used / 2**30:.1f} GB recorded, the limit"
    if shutil.disk_usage(folder).free < (2 * 2**30 if once else MIN_FREE):
        return "the disk is nearly full"
    return None


def main():
    folder = Path(sys.argv[1])
    once = "--once" in sys.argv
    folder.mkdir(parents=True, exist_ok=True)
    lock = open(folder / "lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit("Another recorder writes to this folder.")
    state_file = folder / "state.json"
    state = json.loads(state_file.read_text()) if state_file.exists() else {}
    points = state.setdefault("points", {})
    store = Store(folder)
    web = Web()
    while True:
        started = time.monotonic()
        if reason := full(folder, once):
            sys.exit(f"Stopped: {reason}.")
        done = {}
        for name, job in (
            ("german files", lambda: record_german(web, store, points)),
            ("finnish values", lambda: record_finnish(web, store, points, state)),
            ("forecast fields", lambda: record_forecasts(web, store, points, state, time.monotonic() + (6 * 3600 if once else ROUND_S * 0.8))),
        ):
            try:
                done[name] = job()
            except Exception as problem:  # one source being down must not stop the others
                done[name] = f"FAILED {type(problem).__name__}: {problem}"
            if name == "german files" and not isinstance(done[name], str):
                state["german_complete"] = True
            tmp = state_file.with_suffix(".tmp")
            tmp.write_text(json.dumps(state))
            tmp.replace(state_file)
        store.close()
        state["mb"] = round(state.get("mb", 0) + web.bytes / 1e6, 1)
        log(json.dumps(done), f"{web.bytes / 1e6:.0f} MB in {time.monotonic() - started:.0f} s, {len(points)} stations")
        web.bytes = 0
        if once:
            # A scheduled job must turn red when a source brought nothing, not lose a day quietly.
            sys.exit(1 if any(isinstance(result, str) for result in done.values()) else 0)
        time.sleep(max(30, ROUND_S - (time.monotonic() - started)))


if __name__ == "__main__":
    main()
