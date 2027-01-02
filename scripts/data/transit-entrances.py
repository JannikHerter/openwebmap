#!/usr/bin/env python3
"""The entrances of metro stations, for the timetable import (scripts/data/build-overlays.sh).

    transit-entrances.py IN.geojsonseq OUT.json

IN is `osmium export -f geojsonseq` of the OSM nodes `railway=subway_entrance`. OUT is one JSON array
of [lat, lon], ordered, without those people can't use (`access` no or private). The region file is
merged from several extracts, so a node can come twice.
docs/data-sources/map-layers.md
"""

import json
import os
import sys


def main() -> int:
    src, out = sys.argv[1], sys.argv[2]
    found = set()
    with open(src, encoding="utf-8") as f:
        for line in f:
            # geojsonseq: each record starts with an RS (0x1e) character
            line = line.strip().lstrip("\x1e")
            if not line:
                continue
            feature = json.loads(line)
            tags = feature.get("properties") or {}
            geometry = feature.get("geometry") or {}
            if geometry.get("type") != "Point" or tags.get("railway") != "subway_entrance":
                continue
            if tags.get("access") in ("no", "private"):
                continue
            lon, lat = geometry["coordinates"][:2]
            found.add((round(lat, 6), round(lon, 6)))
    # a hidden name while it is written: the gateway serves data/tiles, but no dot files
    part = os.path.join(os.path.dirname(out), "." + os.path.basename(out) + ".part")
    with open(part, "w", encoding="utf-8") as f:
        json.dump(sorted(found), f, separators=(",", ":"))
    os.replace(part, out)
    print(f"    {len(found)} entrances of metro stations")
    return 0


if __name__ == "__main__":
    sys.exit(main())
