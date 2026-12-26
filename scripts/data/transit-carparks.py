#!/usr/bin/env python3
"""Park-and-ride and hiking car parks for the transit service (scripts/data/build-overlays.sh).

    transit-carparks.py IN.geojsonseq OUT.json

IN is `osmium export -f geojsonseq` of the OSM objects tagged `park_ride=*`, `hiking=yes` or `amenity=bicycle_parking`
(osmium's tags filter, run by build-overlays.sh). Of those, the car parks
(`amenity=parking`) are written as one JSON array, ordered by id:

    [{"id": "w123", "name": "P+R Hürth", "lat": 50.87, "lon": 6.87, "parkRide": true,
      "hiking": false}, ...]

`parkRide` is any value of park_ride but "no" (OSM has yes, bus, train, tram, …), except
on a "Kiss+Ride" (for dropping off);
`hiking` is hiking=yes. A car park drawn as an area is placed at the middle of its outline's
corners (a car park is small: the walk from there is what a plan shows). The region file is
merged from several extracts, so an object can come twice: the first is kept.
docs/data-sources/transit.md#park-and-ride.
"""

import json
import os
import re
import struct
import sys

# "Kiss+Ride", "Kiss & Ride", "Kiss'n'Ride", not a town called Kissing
KISS = re.compile(r"kiss\W*(and|und|n|&|\+)?\W*ride", re.IGNORECASE)


def middle(geometry: dict) -> tuple[float, float] | None:
    kind = geometry.get("type")
    coords = geometry.get("coordinates")
    if kind == "Point":
        return coords[1], coords[0]
    if kind == "LineString":
        ring = coords
    elif kind == "Polygon":
        ring = coords[0]
    elif kind == "MultiPolygon":
        ring = [c for poly in coords for c in poly[0]]
    else:
        return None
    if not ring:
        return None
    # a closed ring repeats its first corner
    if len(ring) > 1 and ring[0] == ring[-1]:
        ring = ring[:-1]
    return sum(c[1] for c in ring) / len(ring), sum(c[0] for c in ring) / len(ring)


def main() -> int:
    src, out = sys.argv[1], sys.argv[2]
    racks = set()
    seen: dict[str, dict] = {}
    with open(src, encoding="utf-8") as f:
        for line in f:
            # geojsonseq: each record starts with an RS (0x1e) character
            line = line.strip().lstrip("\x1e")
            if not line:
                continue
            feature = json.loads(line)
            tags = feature.get("properties") or {}
            if tags.get("amenity") == "bicycle_parking":
                if tags.get("access") in (None, "yes", "public", "permissive"):
                    at = middle(feature.get("geometry") or {})
                    if at:
                        racks.add(at)
                continue
            if tags.get("amenity") != "parking":
                continue
            # a "Kiss+Ride" is for dropping off, not parking (NL tags some park_ride=yes)
            park_ride = tags.get("park_ride", "no") != "no" and not KISS.search(
                tags.get("name", "")
            )
            hiking = tags.get("hiking") == "yes"
            if not park_ride and not hiking:
                continue
            osm_id = str(tags.get("@type", "?"))[:1] + str(tags.get("@id", feature.get("id", "")))
            if osm_id in seen:
                continue
            at = middle(feature.get("geometry") or {})
            if not at:
                continue
            seen[osm_id] = {
                "id": osm_id,
                "name": tags.get("name", ""),
                "lat": round(at[0], 6),
                "lon": round(at[1], 6),
                "parkRide": park_ride,
                "hiking": hiking,
            }
    # Latitude, longitude as little-endian floats in latitude order (bike-access.ts).
    bikes = os.path.join(os.path.dirname(out), "bike-parking.bin")
    part = os.path.join(os.path.dirname(out), ".bike-parking.bin.part")
    with open(part, "wb") as f:
        # A region without racks still needs a non-empty file to pass swap-staged.sh.
        f.write(struct.pack("<I", len(racks)))
        for point in sorted(racks):
            f.write(struct.pack("<ff", *point))
    os.replace(part, bikes)
    print(f"    {len(racks)} bike parking locations")
    rows = [seen[k] for k in sorted(seen)]
    # a hidden name while it is written: the gateway serves data/tiles, but no dot files
    part = os.path.join(os.path.dirname(out), "." + os.path.basename(out) + ".part")
    with open(part, "w", encoding="utf-8") as f:
        json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(part, out)
    print(
        f"    {len(rows)} car parks: {sum(r['parkRide'] for r in rows)} park and ride, "
        f"{sum(r['hiking'] for r in rows)} for hikers"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
