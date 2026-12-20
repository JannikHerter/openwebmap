#!/usr/bin/env python3
"""Check country coverage on a gateway, an individual service or a local data file.

python3 -I scripts/data/check-coverage.py --url http://localhost:8080
python3 -I scripts/data/check-coverage.py --router http://localhost:8002
python3 -I scripts/data/check-coverage.py --router http://localhost:8002 --trace
python3 -I scripts/data/check-coverage.py --search http://localhost:2322
python3 -I scripts/data/check-coverage.py --terrain data/tiles/terrain.pmtiles
python3 -I scripts/data/check-coverage.py --admins data/valhalla/admins.sqlite
"""

import argparse
import gzip
import json
import math
import os
from pathlib import Path
import re
import runpy
import sqlite3
import struct
import subprocess
import sys
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import zlib

HERE = Path(__file__).resolve().parent
# One city, a point nearby for reverse lookup, and a short drive (lon, lat).
# Include the twenty-country capacity trial. Only codes in regions.sh are tested.
TRIPS = {
    "de": ("Berlin", (13.405, 52.52), (13.377, 52.517)),
    "nl": ("Amsterdam", (4.895, 52.37), (4.912, 52.358)),
    "be": ("Bruxelles", (4.3517, 50.8503), (4.383, 50.841)),
    "lu": ("Luxembourg", (6.1319, 49.6116), (6.134, 49.596)),
    "at": ("Wien", (16.369, 48.202), (16.381, 48.185)),
    "ch": ("Bern", (7.4474, 46.948), (7.432, 46.927)),
    "li": ("Vaduz", (9.5216, 47.1411), (9.5102, 47.1678)),
    "fr": ("Paris", (2.3522, 48.8566), (2.365, 48.867)),
    "mc": ("Monaco", (7.4245, 43.7384), (7.422, 43.736)),
    "dk": ("København", (12.5683, 55.6761), (12.572, 55.681)),
    "cz": ("Praha", (14.421, 50.087), (14.427, 50.085)),
    "pl": ("Warszawa", (21.0122, 52.2297), (21.015, 52.234)),
    "ad": ("Andorra la Vella", (1.5218, 42.5063), (1.528, 42.509)),
    "ba": ("Sarajevo", (18.40961, 43.85621), (18.386, 43.851)),
    "hr": ("Zagreb", (15.9813, 45.80639), (16.002, 45.798)),
    "hu": ("Budapest", (19.0402, 47.4979), (19.05, 47.502)),
    "me": ("Podgorica", (19.263, 42.4405), (19.243, 42.452)),
    "rs": ("Београд", (20.45942, 44.81069), (20.436, 44.813)),
    "sk": ("Bratislava", (17.108, 48.148), (17.117, 48.146)),
    "si": ("Ljubljana", (14.50513, 46.05249), (14.5314, 46.0613)),
}

# Short drives over land borders. A route within each country alone can pass
# even when the extracts are disconnected at the border.
AACHEN = (6.087, 50.773)
MAASTRICHT = (5.690, 50.846)
BORDERS = {
    ("de", "nl"): (AACHEN, MAASTRICHT),
    ("de", "be"): (AACHEN, (6.032, 50.63)),  # Eupen
    ("de", "lu"): ((6.648, 49.755), TRIPS["lu"][1]),  # Trier
    ("de", "at"): ((12.125, 47.853), (12.169, 47.584)),  # Rosenheim – Kufstein
    ("de", "ch"): ((9.174, 47.667), (8.899, 47.557)),  # Konstanz – Frauenfeld
    ("nl", "be"): (MAASTRICHT, (5.567, 50.634)),  # Liège
    ("be", "lu"): ((5.816, 49.682), TRIPS["lu"][1]),  # Arlon
    ("at", "ch"): ((9.743, 47.501), (9.369, 47.424)),  # Bregenz – St. Gallen
    ("at", "li"): ((9.598, 47.237), TRIPS["li"][1]),  # Feldkirch
    ("ch", "li"): ((9.477, 47.139), TRIPS["li"][1]),  # Buchs
    ("si", "hr"): ((15.591, 45.905), TRIPS["hr"][1]),
    ("hr", "ba"): ((18.015, 45.157), (17.993, 45.137)),
    ("hr", "rs"): ((18.999, 45.351), (19.231, 45.126)),
    ("hr", "me"): ((18.218, 42.585), (18.533, 42.452)),
    ("ba", "rs"): ((19.339, 44.187), (19.378, 44.19)),
    ("ba", "me"): ((18.343, 42.713), (18.533, 42.452)),
    ("me", "rs"): ((19.75, 43.028), (19.651, 43.39)),
    ("de", "fr"): ((7.815, 48.571), (7.752, 48.581)),  # Kehl – Strasbourg
    ("de", "dk"): ((9.435, 54.785), (9.402, 54.849)),  # Flensburg – Kruså
    ("de", "cz"): ((12.236, 50.006), (12.371, 50.078)),  # Waldsassen – Cheb
    ("de", "pl"): ((14.988, 51.153), (15.007, 51.15)),  # Görlitz – Zgorzelec
    ("be", "fr"): ((3.264, 50.824), (3.067, 50.631)),  # Kortrijk – Lille
    ("lu", "fr"): (TRIPS["lu"][1], (6.169, 49.358)),  # Thionville
    ("ch", "fr"): ((7.586, 47.558), (7.337, 47.749)),  # Basel – Mulhouse
    ("at", "cz"): ((16.636, 48.715), (16.636, 48.806)),  # Poysdorf – Mikulov
    ("at", "sk"): ((16.946, 48.147), TRIPS["sk"][1]),  # Hainburg
    ("at", "hu"): ((16.523, 47.846), (16.588, 47.682)),  # Eisenstadt – Sopron
    ("at", "si"): ((15.435, 47.069), (15.647, 46.558)),  # Graz – Maribor
    ("fr", "ad"): ((1.838, 42.719), TRIPS["ad"][1]),  # Ax-les-Thermes
    ("fr", "mc"): ((7.327, 43.708), TRIPS["mc"][2]),  # coast east of Nice – Monaco
    ("pl", "cz"): ((18.646, 49.749), (18.624, 49.747)),  # Cieszyn – Český Těšín
    ("pl", "sk"): ((21.685, 49.694), (21.57, 49.304)),  # Krosno – Svidník
    ("cz", "sk"): ((16.885, 48.755), (17.017, 48.658)),  # Břeclav – Kúty
    ("hu", "sk"): ((18.741, 47.793), (18.719, 47.799)),  # Esztergom – Štúrovo
    ("hu", "si"): ((16.99, 46.453), (16.451, 46.566)),  # Nagykanizsa – Lendava
    ("hu", "hr"): ((18.684, 45.994), (18.695, 45.552)),  # Mohács – Osijek
    ("hu", "rs"): ((20.149, 46.253), (19.669, 46.099)),  # Szeged – Subotica
}


def region():
    box, *codes = subprocess.check_output(
        ["bash", "-ec", 'source "$1"; printf "%s\\n" "$TILES_BBOX" "${COUNTRY_CODES[@]}"',
         "bash", HERE / "regions.sh"], text=True
    ).splitlines()
    return list(map(float, box.split(","))), codes


def check_admins(path, countries):
    # Neighbours and subdivisions can be present too. A polygon count alone
    # cannot prove coverage of the intended countries.
    try:
        db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
        try:
            codes = {code.upper() for code, in db.execute(
                "select iso_code from admins where admin_level = 2") if code}
        finally:
            db.close()
    except sqlite3.Error as err:
        raise ValueError(f"cannot check admins.sqlite: {err}") from err
    print(f"==> admins.sqlite: {len(codes)} countries ({', '.join(sorted(codes))})")
    missing = {code.upper() for code in countries} - codes
    if missing:
        raise ValueError(f"admins.sqlite missing countries: {', '.join(sorted(missing))} "
                         "— check country relations in regions.sh")


def archive(header, size, bounds, low, high, kind):
    """PMTiles v3 stores zooms and a box in ten-millionths of a degree in the first 127 bytes."""
    if len(header) != 127 or header[:8] != b"PMTiles\x03" or header[99] != kind:
        raise ValueError("unexpected PMTiles header or tile type")
    offset, length = struct.unpack_from("<QQ", header, 56)
    if not length or offset < 127 or offset + length > size:
        raise ValueError("missing or truncated tile data")
    if header[100] > low or header[101] < high:
        raise ValueError(f"z{header[100]}–{header[101]}, expected z{low}–{high}")
    if not header[100] <= header[118] <= header[101]:
        raise ValueError(f"centre zoom {header[118]} outside z{header[100]}–{header[101]}")
    w, s, e, n = struct.unpack_from("<4i", header, 102)
    west, south, east, north = [round(x * 1e7) for x in bounds]
    if w > west + 1 or s > south + 1 or e < east - 1 or n < north - 1:
        raise ValueError(f"bounds {[x / 1e7 for x in (w,s,e,n)]} do not cover {bounds}")


def map_header(url, bounds, *schema):
    with urlopen(Request(url, headers={"Range": "bytes=0-126"}), timeout=20) as res:
        location = res.headers.get("Content-Range", "")
        if res.status != 206 or not location.startswith("bytes 0-126/"):
            raise ValueError("no header range response")
        archive(res.read(127), int(location.split("/")[1]), bounds, *schema)


def city_tile(tool, url, name, z, point):
    """A wide enough header doesn't prove that a new country's tiles are in the archive."""
    lon, lat = point
    x = math.floor((lon + 180) / 360 * 2**z)
    y = math.floor((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * 2**z)
    tile = f"{z}/{x}/{y}"
    result = subprocess.run(
        [tool, "tile", f"{url}/tiles/{name}.pmtiles", str(z), str(x), str(y)],
        capture_output=True, timeout=30
    )
    if result.returncode:
        raise ValueError(f"{tile}: {result.stderr.decode(errors='replace').strip() or 'tile unavailable'}")
    data = result.stdout
    if name == "terrain":
        if (len(data) <= 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP"
                or int.from_bytes(data[4:8], "little") + 8 != len(data)):
            raise ValueError(f"{tile}: missing or incomplete WebP terrain")
    else:
        if data.startswith(b"\x1f\x8b"):
            data = gzip.decompress(data)
        # MVT layer names are length-delimited strings in field 1. This is
        # a quick check at a city centre, not a full geometry decoder.
        if b"\x0a\x05roads" not in data or b"\x0a\x09buildings" not in data:
            raise ValueError(f"{tile}: expected roads and buildings")


def request(url, body=None):
    req = Request(url, json.dumps(body).encode() if body else None, {"Content-Type": "application/json"})
    with urlopen(req, timeout=20) as res:
        return json.load(res)


def place(url, code, point, tolerance):
    for feature in request(url)["features"]:
        if feature["properties"].get("countrycode", "").lower() != code:
            continue
        lon, lat = feature["geometry"]["coordinates"]
        if max(abs(lon - point[0]), abs(lat - point[1])) <= tolerance:
            return
    raise ValueError(f"no result near {point} in {code}")


def route(url, decode, start, end, countries=None):
    locations = [{"lon": lon, "lat": lat} for lon, lat in (start, end)]
    body = {"locations": locations, "costing": "auto"}
    if countries:
        body["elevation_interval"] = 100
    trip = request(url + "/route", body)["trip"]
    summary = trip["summary"]
    leg = trip["legs"][0]
    if trip["status"] != 0 or not leg["shape"] or not 0 < summary["length"] < 100:
        raise ValueError("no short route")
    # Valhalla repeats the requested locations even when it snapped both to
    # distant streets. Check the endpoints of the polyline (latitude first).
    shape = decode(leg["shape"])
    for (x, y), (lat, lon) in ((start, shape[0]), (end, shape[-1])):
        if math.hypot((lon - x) * math.cos(math.radians(y)), lat - y) * 111_320 > 600:
            raise ValueError(f"route misses the probe near {x},{y}")
    if countries:
        heights = leg.get("elevation")
        if not heights or any(h is None or not -500 <= h <= 9000 for h in heights):
            raise ValueError("missing or invalid route elevation")
        # Walk the exact path. A nearby crossing or a different parallel road
        # chosen by a fuzzy map match could hide an incorrect admin polygon.
        trace = request(url + "/trace_attributes", {
            "costing": "auto", "encoded_polyline": leg["shape"], "shape_match": "edge_walk",
            "filters": {"action": "include", "attributes": ["node.admin_index", "admin.country_code"]},
        })
        found = {row["country_code"].lower() for row in trace.get("admins", []) if row.get("country_code")}
        if countries - found:
            raise ValueError(f"graph trace missing countries: {', '.join(sorted(countries - found))}")


FILES = {"mapBytes": "pmtiles", "routingBytes": "routing.tar",
         "routingGzBytes": "routing.tar.gz", "searchBytes": "search.sqlite"}


def catalogue(url, regions, files):
    base = url + "/tiles/offline/"
    entries = request(base + "regions.json")["regions"]
    listed = {r["id"]: r for r in entries}
    issues = []
    if len(listed) != len(entries):
        issues.append("duplicate region ids")
    for name, bounds in regions.items():
        r = listed.get(name)
        if not r:
            issues.append(f"{name} missing")
        elif r.get("bbox") != bounds:
            issues.append(f"{name} has different bounds")
        elif not re.fullmatch(r"[a-zA-Z0-9]+", r.get("built", "")) or any(r.get(k, 0) <= 0 for k in FILES):
            issues.append(f"{name} incomplete")
        # Format 2 carries OSM object ids and named places on house numbers.
        # Android can still read older builds. New country builds need both.
        elif r.get("searchFormat") != 2:
            issues.append(f"{name} uses search format {r.get('searchFormat')} (expected 2)")
        elif "poisBytes" in r and r["poisBytes"] <= 0:
            issues.append(f"{name} has empty extra POI tiles")
        elif files:
            # A complete catalogue can still point at an older archive that
            # is no longer pinned. HEAD checks the recipe's sources too.
            downloads = FILES | {"poisBytes": "pois.pmtiles"} if "poisBytes" in r else FILES
            for key, suffix in downloads.items():
                filename = f"{name}.{r['built']}.{suffix}"
                try:
                    with urlopen(Request(base + filename, method="HEAD"), timeout=20) as res:
                        size = res.headers.get("Content-Length")
                        if res.status != 200 or size != str(r[key]):
                            issues.append(f"{filename} reports {size} bytes, expected {r[key]}")
                except OSError as err:
                    issues.append(f"{filename}: {err}")
    if issues:
        raise ValueError(", ".join(issues))


def offline_areas(path, bounds):
    regions = {}
    west, south, east, north = bounds
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        key, name, box = line.split("\t")
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", key) or not name.strip() or key in regions:
            raise ValueError(f"{key}: invalid or duplicate offline region")
        w, s, e, n = map(float, box.split(","))
        if not (west <= w < e <= east and south <= s < n <= north):
            raise ValueError(f"{key}: invalid offline box or outside TILES_BBOX")
        regions[key] = [w, s, e, n]
    return regions


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--url", default="http://localhost:8080", help="gateway URL")
    mode.add_argument("--router", help="only check local trips and crossings on this Valhalla URL")
    mode.add_argument("--search", help="only check forward and reverse searches on this geocoder URL")
    mode.add_argument("--terrain", type=Path, help="check this terrain extract only, without the network")
    mode.add_argument("--admins", type=Path, help="check a Valhalla admin database without the network")
    mode.add_argument("--config", action="store_true", help="check probe coverage without the network")
    mode.add_argument("--trips", help="emit benchmark trips as JSON for 'all' or comma-separated ISO codes")
    parser.add_argument("--files", action="store_true", help="also HEAD each configured offline download")
    parser.add_argument("--trace", action="store_true", help="with --router, check elevations and trace "
                        "countries on each path, including the return drive across each border")
    parser.add_argument("--tiles", action="store_true", help="check full-detail city tiles using data/bin/pmtiles")
    args = parser.parse_args()
    if args.trace and not args.router:
        parser.error("--trace requires --router")
    standalone = args.router or args.search or args.trips is not None
    if (args.files or args.tiles) and (standalone or args.config or args.terrain or args.admins):
        parser.error("--files and --tiles require a gateway check")
    tool = Path(os.getenv("OWM_DATA") or HERE.parents[1] / "data") / "bin/pmtiles"
    if args.tiles and not os.access(tool, os.X_OK):
        parser.error(f"--tiles needs {tool} (set OWM_DATA to the directory containing bin/pmtiles)")
    bounds, codes = region()
    if args.admins:
        check_admins(args.admins, codes)
        return True
    if args.terrain:
        with args.terrain.open("rb") as f:
            archive(f.read(127), os.fstat(f.fileno()).st_size, bounds, 0, int(os.getenv("TERRAIN_MAXZOOM") or 12), 4)
        return True

    # A private graph can be benchmarked before the offline catalogue exists.
    regions = {} if standalone else offline_areas(HERE / "offline-regions.tsv", bounds)
    for code in codes:
        if code not in TRIPS:
            raise ValueError(f"add a trip for {code} to {__file__}")
        for x, y in TRIPS[code][1:]:
            if not (bounds[0] <= x <= bounds[2] and bounds[1] <= y <= bounds[3]):
                raise ValueError(f"{code} trip outside TILES_BBOX")
            if not standalone and not any(w <= x <= e and s <= y <= n for w, s, e, n in regions.values()):
                raise ValueError(f"{code} trip outside all offline regions")
    if args.config:
        return True
    if args.trips is not None:
        selected = codes if args.trips == "all" else args.trips.split(",")
        if len(set(selected)) != len(selected) or not set(selected).issubset(codes):
            parser.error(f"select each country once from {','.join(codes)} or use all")
        print(json.dumps([{"name": name, "at": at, "end": end}
                          for name, at, end in (TRIPS[code] for code in selected)]))
        return True

    failures = 0

    def check(label, fn, *params):
        nonlocal failures
        try:
            fn(*params)
            print(f"ok    {label}")
        except (OSError, ValueError, TypeError, KeyError, IndexError, EOFError, zlib.error, subprocess.TimeoutExpired) as err:
            failures += 1
            print(f"FAIL  {label}  {err}", file=sys.stderr)

    url = args.url.rstrip("/")

    def check_places(search):
        for code in codes:
            name, start, _ = TRIPS[code]
            if args.tiles:
                check(f"{code} basemap z15", city_tile, tool, url, "basemap", 15, start)
                check(f"{code} terrain z12", city_tile, tool, url, "terrain", 12, start)
            query = urlencode({"q": name, "limit": 5})
            reverse = urlencode({"lon": start[0], "lat": start[1], "limit": 1})
            check(f"{code} search", place, f"{search}/api?{query}", code, start, 0.1)
            check(f"{code} reverse", place, f"{search}/reverse?{reverse}", code, start, 0.01)

    if args.search:
        check_places(args.search.rstrip("/"))
        return not failures

    # Only route checks need the comparison script. Other jobs can copy this file alone.
    decode = runpy.run_path(str(HERE.parent / "bench/valhalla-compare.py"))["decode6"]
    router = args.router.rstrip("/") if args.router else url + "/api/route"
    for code in codes:
        _, start, end = TRIPS[code]
        check(f"{code} route", route, router, decode, start, end, {code} if args.trace else None)
    for (a, b), (start, end) in BORDERS.items():
        if a in codes and b in codes:
            check(f"{a} → {b} route", route, router, decode, start, end, {a, b} if args.trace else None)
            if args.trace:
                check(f"{b} → {a} route", route, router, decode, end, start, {a, b})
    if args.router:
        return not failures

    for name, schema in [("basemap", (0, 15, 1)), ("shields", (7, 15, 1)), ("terrain", (0, 12, 4))]:
        check(name, map_header, f"{url}/tiles/{name}.pmtiles", bounds, *schema)
    check_places(url + "/api/search")
    check("offline catalogue and files" if args.files else "offline catalogue", catalogue, url, regions, args.files)
    return not failures


if __name__ == "__main__":
    try:
        sys.exit(0 if main() else 1)
    except (OSError, ValueError, subprocess.CalledProcessError) as err:
        sys.exit(f"coverage check failed: {err}")
