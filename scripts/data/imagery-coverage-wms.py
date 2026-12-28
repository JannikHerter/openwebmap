"""Partial orthophoto surveys, from one transparent GetMap per publisher.

Run with Python 3, rasterio and shapely. Pass a directory to keep/reuse the
PNG responses. Updates only the entries below in imagery-coverage.json.
"""
import json
import math
from pathlib import Path
import subprocess
import sys
import urllib.parse
import urllib.request

import numpy as np
from rasterio.features import shapes
from rasterio.io import MemoryFile
from shapely.geometry import LineString, Polygon, shape
from shapely.ops import split

ROOT = Path(__file__).resolve().parents[2]
# WGS84 window, square image size and simplification in Web Mercator metres.
# GI only adds the part south of Spain's land polygon where PNOA has photos.
SURVEYS = {
    "FI-HEL": ((24.74, 59.94, 25.32, 60.34), 1024, 90),
    "FI-ESP": ((24.30, 59.98, 24.99, 60.46), 1400, 90),
    "FI-TKU": ((21.95, 60.27, 22.72, 60.77), 1600, 90),
    "GI": ((-5.371, 36.11, -5.337, 36.156), 512, 20),
    "HR": ((13.4, 42.3, 19.5, 46.6), 1950, 340),
    "IS": ((-24.6, 63.15, -13.1, 66.65), 1900, 450),
    "MD": ((27.8, 45.4, 30.4, 47.1), 1200, 250),
    "SE-GBG": ((11.5, 57.48, 12.35, 57.98), 1024, 120),
}
R = 6378137


def metres(lon, lat):
    return round(R * math.radians(lon), 2), round(R * math.asinh(math.tan(math.radians(lat))), 2)


def degrees(x, y):
    return [round(math.degrees(x / R), 4), round(math.degrees(math.atan(math.sinh(y / R))), 4)]


def fetch(up, bbox, size, path):
    if path and path.exists():
        return path.read_bytes()
    params = dict(SERVICE="WMS", VERSION="1.3.0", REQUEST="GetMap", LAYERS=up["layers"],
                  STYLES="", CRS="EPSG:3857", BBOX=",".join(map(str, bbox)),
                  WIDTH=size, HEIGHT=size, FORMAT="image/png", TRANSPARENT="TRUE")
    url = up["url"] + "?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(url, headers={"User-Agent": "OpenWebMap/0.1 (+https://github.com/JannikHerter/openwebmap)"})
    with urllib.request.urlopen(request, timeout=60) as response:
        body = response.read(16 * 1024 * 1024)
    if path:
        path.write_bytes(body)
    return body


def exteriors(poly):
    # The proxy indexes outer rings only. Cut across sizable holes so they
    # become borders (PNG), not interiors filled by a white JPEG.
    for hole in poly.interiors:
        if Polygon(hole).area > 4:
            x = Polygon(hole).representative_point().x
            for part in split(poly, LineString([(x, -1), (x, 4097)])).geoms:
                yield from exteriors(part)
            return
    yield poly.exterior


def outline(code, up, cache):
    (west, south, east, north), size, tolerance = SURVEYS[code]
    bounds = (*metres(west, south), *metres(east, north))
    w, s, e, n = bounds
    dx, dy = (e - w) / size, (n - s) / size
    body = fetch(up, bounds, size, cache and cache / f"{code}.png")
    with MemoryFile(body) as mem, mem.open(driver="PNG") as image:
        if (image.width, image.height, image.count) != (size, size, 4):
            raise ValueError(f"{code}: expected an RGBA survey")
        mask = image.read(4) >= 128
        if up.get("collar") in ("white", "both"):
            mask &= np.min(image.read([1, 2, 3]), axis=0) < 243
        if up.get("collar") in ("black", "both"):
            mask &= np.max(image.read([1, 2, 3]), axis=0) > 12
    if mask.all() or not mask.any():
        raise ValueError(f"{code}: missing coverage edge")
    rings = []
    for geom, _ in shapes(mask.astype("uint8"), mask=mask):
        poly = shape(geom)
        # The grey line between Turku's black and white backgrounds is one pixel wide.
        if poly.area < 4 or (up.get("collar") == "both" and poly.buffer(-1).is_empty):
            continue
        for line in exteriors(poly):
            projected = Polygon([(w + x * dx, n - y * dy) for x, y in line.coords])
            simple = projected.simplify(tolerance)
            rings.append([degrees(x, y) for x, y in simple.exterior.coords])
    if not rings:
        raise ValueError(f"{code}: empty footprint")
    return rings


if __name__ == "__main__":
    cache = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    if cache:
        cache.mkdir(parents=True, exist_ok=True)
    sources = json.loads(subprocess.check_output([
        "node", "--input-type=module", "-e",
        "import {IMAGERY_SOURCES} from './apps/places/src/imagery.ts'; console.log(JSON.stringify(IMAGERY_SOURCES))",
    ], cwd=ROOT))
    file = ROOT / "apps/places/src/imagery-coverage.json"
    areas = json.loads(file.read_text())
    for code in SURVEYS:
        source = next(src for src in sources if code in src["regions"])
        rings = outline(code, source["upstream"], cache)
        areas[code] = rings
        print(code, len(rings), "rings,", sum(map(len, rings)), "points")
    file.write_text(json.dumps(areas, sort_keys=True, separators=(",", ":")) + "\n")
