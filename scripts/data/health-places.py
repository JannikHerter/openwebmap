"""Places to check a new search index and routing graph with, for any country: its most important
towns, from a Photon dump (JSON lines on stdin; only the lines of places are needed).

    zstd -dc luxemburg.jsonl.zst | grep '"osm_key":"place"' | python3 -I health-places.py lu

Prints up to eight, one per line, the most important first: the name for a URL, tab, "lat,lon".
"""

import heapq
import json
import sys
from urllib.parse import quote

TOWNS = {"city", "town", "village", "hamlet", "suburb", "quarter"}

country = sys.argv[1]
towns = {}
for line in sys.stdin:
    record = json.loads(line)
    if record.get("type") != "Place":
        continue
    for place in record["content"]:
        name = place.get("name", {}).get("name")
        if (
            name
            and place.get("country_code") == country
            and place.get("osm_key") == "place"
            and place.get("osm_value") in TOWNS
        ):
            lon, lat = place["centroid"]
            # (a town can be there twice, as its node and as its border)
            score = place.get("importance", 0)
            if score >= towns.get(name, (0,))[0]:
                towns[name] = (score, name, lat, lon)
for _, name, lat, lon in heapq.nlargest(8, towns.values()):
    print(f"{quote(name, safe='')}\t{lat:.5f},{lon:.5f}")
