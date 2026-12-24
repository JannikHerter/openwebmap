#!/usr/bin/env python3
"""The numbers of one region of planet-region.sh as JSON: what the extract holds, what Valhalla's graph
of it holds, and what the build took.

    python3 -I scripts/bench/planet-region-stats.py <extract> <pbf> <work folder> <build folder> <sections.txt>
"""

import json
import re
import sys
from pathlib import Path

extract, pbf, work, build, sections = sys.argv[1], *map(Path, sys.argv[2:])
info = json.loads((work / "fileinfo.json").read_text())
count = info["data"]["count"]
tags = {}
for kind in ("node", "way", "relation"):
    for line in (work / f"tags-{kind}.txt").read_text().splitlines():
        n, key = line.split("\t")[:2]
        tags.setdefault(key.strip('"'), {})[kind] = int(n)

text = sections.read_text()
nodes, edges = map(int, re.search(r"(\d+) nodes, (\d+) directed edges", text).groups())
# "section  level 0  level 1  level 2  all MB  share": only what is there for every level
rows = {}
levels = re.findall(r"level (\d)", text.splitlines()[0])
for line in text.splitlines()[1:]:
    m = re.match(r"(.{32})((?:\s+[\d.]+)+)", line)
    if m:
        rows[m[1].strip()] = [float(x) for x in m[2].split()[: len(levels) + 1]]

stages = {}
for f in sorted((build / "metrics").glob("*.txt"), key=lambda f: f.stat().st_mtime):
    d = dict(kv.split("=", 1) for kv in f.read_text().split() if "=" in kv)
    stages[f.stem] = {
        "wall_s": float(d["wall_s"]),
        "cpu_s": round(int(d["cpu_usage_usec"]) / 1e6, 1),
        "memory_peak": int(d["memory_peak"]),
        "anon_peak": int(d.get("max_anon", 0)),  # (a stage can end before it was looked at)
        "disk_peak": int(d.get("max_disk", 0)),
    }

size, tar = pbf.stat().st_size, (build / "valhalla_tiles.tar").stat().st_size
json.dump(
    {
        "extract": extract,
        "osm_timestamp": info["header"]["option"].get("osmosis_replication_timestamp"),
        "pbf_bytes": size,
        "osm": {
            "nodes": count["nodes"],
            "ways": count["ways"],
            "relations": count["relations"],
            "buildings": sum(tags.get("building", {}).values()),
            "highway_ways": tags.get("highway", {}).get("way", 0),
            "named_objects": sum(tags.get("name", {}).values()),
            "by_type": tags,
        },
        "countries": json.loads((work / "countries.json").read_text()),
        "graph": {
            "tar_bytes": tar,
            "traffic_tar_bytes": (build / "traffic.tar").stat().st_size,
            "nodes": nodes,
            "directed_edges": edges,
            "bytes_per_directed_edge": round(tar / edges, 2),
            "directed_edges_per_pbf_gb": round(edges / size * 1e9),
            "section_columns": [f"level {x} MB" for x in levels] + ["all MB"],
            "sections": rows,
        },
        "build": {
            "wall_s": round(sum(s["wall_s"] for s in stages.values()), 1),
            "cpu_s": round(sum(s["cpu_s"] for s in stages.values()), 1),
            "memory_peak_with_page_cache": max(s["memory_peak"] for s in stages.values()),
            "anon_peak": max(s["anon_peak"] for s in stages.values()),
            # of the build's own files, without the extract and the admin and time zone databases
            "disk_peak": max(s["disk_peak"] for s in stages.values()),
            "stages": stages,
        },
    },
    sys.stdout,
    indent=1,
)
print()
