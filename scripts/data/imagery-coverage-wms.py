"""Partial orthophoto surveys, from one transparent GetMap per publisher.

Run with Python 3, rasterio and shapely. Pass a directory to keep/reuse the
PNG responses. For the individual OpenAerialMap drone rasters use --drones instead.
Updates only the entries below in imagery-coverage.json.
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
from rasterio.transform import Affine
from rasterio.warp import transform_geom
from shapely.geometry import LineString, Polygon, box, shape
from shapely.ops import split, unary_union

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
# Only individually reviewed, dated OpenAerialMap records.
DRONES = {
    "NO-DIK-2026": "6a5d486cac94857a6f4ad028",
    "IS-AKU-2021": "663a49426049ef00013b842a",
    "IS-BUD-2022": "6633bbde6049ef00013b8250",
    "IS-HOL-2022": "663426676049ef00013b827c",
}
R = 6378137


def metres(lon, lat):
    return round(R * math.radians(lon), 2), round(R * math.asinh(math.tan(math.radians(lat))), 2)


def degrees(x, y, digits=4):
    return [round(math.degrees(x / R), digits), round(math.degrees(math.atan(math.sinh(y / R))), digits)]


def download(url, path):
    if path and path.exists():
        return path.read_bytes()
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
    params = dict(SERVICE="WMS", VERSION="1.3.0", REQUEST="GetMap", LAYERS=up["layers"],
                  STYLES="", CRS="EPSG:3857", BBOX=",".join(map(str, bounds)),
                  WIDTH=size, HEIGHT=size, FORMAT="image/png", TRANSPARENT="TRUE")
    url = up["url"] + "?" + urllib.parse.urlencode(params)
    body = download(url, cache and cache / f"{code}.png")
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


def crop_mask(code, template, cache, overview, left, top, zoom):
    # Small, capped surveys: keep exactly the z19 crops with visible pixels.
    # Work in z12 pixel coordinates, as for the overview. Never fetch above the cap.
    size = 256 >> (zoom - 12)
    step = 256 >> (19 - zoom)
    blocks = []
    w, s, e, n = overview.bounds
    for i in range(math.floor(w / size), math.ceil(e / size)):
        for j in range(math.floor(s / size), math.ceil(n / size)):
            if not overview.intersects(box(i*size, j*size, (i+1)*size, (j+1)*size)):
                continue
            x, y = (left << (zoom - 12)) + i, (top << (zoom - 12)) + j
            url = template.format(z=zoom, x=x, y=y)
            body = download(url, cache and cache / f"{code}-{zoom}-{x}-{y}.img")
            with MemoryFile(body) as mem, mem.open() as image:
                if image.width != 256 or image.height != 256 or image.count not in (3, 4):
                    raise ValueError(f"{code}: unexpected image")
                visible = image.dataset_mask().reshape(256//step, step, 256//step, step).any(axis=(1,3))
            offset = Affine.translation(i*size, j*size) * Affine.scale(2)
            blocks.extend(shape(g) for g, _ in shapes(visible.astype("uint8"), visible, transform=offset))
    # Tile bounds are inclusive. Move the edges just inside their cells before rounding.
    return unary_union(blocks).buffer(-0.002, join_style="mitre").simplify(0)


def drone_outline(code, up, cache, max_zoom):
    record = download("https://api.openaerialmap.org/meta/" + DRONES[code],
                      cache and cache / f"{code}.json")
    meta = json.loads(record)["results"]
    if meta["properties"]["tms"] != up["template"] or meta["properties"]["license"] != "CC-BY 4.0":
        raise ValueError(f"{code}: check the survey and grant again")
    west, south, east, north = meta["geojson"]["bbox"]
    w, s, e, n = *metres(west, south), *metres(east, north)
    # Trace the z12 tiles in local pixel coordinates, keeping holes across seams.
    half = math.pi * R
    step = 2 * half / 4096
    left, top = int((w + half) / step), int((half - n) / step)
    right, bottom = int((e + half) / step), int((half - s) / step)
    if not (0 <= right - left <= 2 and 0 <= bottom - top <= 2):
        raise ValueError(f"{code}: unexpected extent")
    parts = []
    for x in range(left, right + 1):
        for y in range(top, bottom + 1):
            url = up["template"].format(z=12, x=x, y=y)
            body = download(url, cache and cache / f"{code}-{x}-{y}.png")
            with MemoryFile(body) as mem, mem.open(driver="PNG") as image:
                if (image.width, image.height, image.count) != (256, 256, 4):
                    raise ValueError(f"{code}: expected an RGBA survey edge")
                mask = image.read(4) > 0
            offset = Affine.translation((x - left) * 256, (y - top) * 256)
            parts.extend(shape(g) for g, _ in shapes(mask.astype("uint8"), mask, transform=offset))
    # Allow two overview pixels for simplification and finer detail at the edge,
    # but never ask outside the raster (404). The tile itself carries exact alpha.
    # The rasters are rotated. Even inside the bbox a corner can give a 404.
    # Straight edges in the native projection curve by metres in WGS84.
    native = shape(transform_geom("EPSG:4326", meta["projection"], meta["geojson"]))
    footprint = shape(transform_geom(meta["projection"], "EPSG:4326", native.segmentize(500)))
    mask = unary_union(parts).buffer(2).simplify(1)
    if max_zoom:
        mask = crop_mask(code, up["template"], cache, mask, left, top, max_zoom)
    rings = []
    for poly in getattr(mask, "geoms", [mask]):
        for line in exteriors(poly):
            outline = Polygon([degrees((left + i / 256) * step - half,
                                       half - (top + j / 256) * step, 7) for i, j in line.coords])
            clipped = outline.intersection(footprint)
            for part in getattr(clipped, "geoms", [clipped]):
                if not part.is_empty:
                    rings.append([[round(x, 7), round(y, 7)] for x, y in part.exterior.coords])
    if not rings:
        raise ValueError(f"{code}: empty footprint")
    return rings


if __name__ == "__main__":
    drones = "--drones" in sys.argv
    paths = [arg for arg in sys.argv[1:] if arg != "--drones"]
    cache = Path(paths[0]) if paths else None
    if cache:
        cache.mkdir(parents=True, exist_ok=True)
    sources = json.loads(subprocess.check_output([
        "node", "--input-type=module", "-e",
        "import {IMAGERY_SOURCES} from './apps/places/src/imagery.ts'; console.log(JSON.stringify(IMAGERY_SOURCES))",
    ], cwd=ROOT))
    file = ROOT / "apps/places/src/imagery-coverage.json"
    areas = json.loads(file.read_text())
    for code in DRONES if drones else SURVEYS:
        source = next(src for src in sources if code in src["regions"])
        if drones:
            rings = drone_outline(code, source["upstream"], cache, source.get("maxZoom"))
        else:
            rings = outline(code, source["upstream"], cache)
        areas[code] = rings
        print(code, len(rings), "rings,", sum(map(len, rings)), "points")
    file.write_text(json.dumps(areas, sort_keys=True, separators=(",", ":")) + "\n")
