#!/usr/bin/env python3
"""What the map data costs per component, and what it would cost for a bigger region.

The yardstick for "does this change let us add countries": run it before and after, on a
dev machine or on the serve host, and compare.

    python3 -I scripts/bench/footprint.py                      # data/ of this checkout
    python3 -I scripts/bench/footprint.py --json before.json   # keep the numbers
    python3 -I scripts/bench/footprint.py --compare before.json
    python3 -I scripts/bench/footprint.py --base 'DE NL BE LU'  # a four-country snapshot
    python3 -I scripts/bench/footprint.py --disk-gb 314        # filesystem capacity in decimal GB
    python3 -I scripts/bench/footprint.py --reference --disk-gb 314   # no local data required
    python3 -I scripts/bench/footprint.py --scenario 'next' 17.16 6.88 28 6.9
    python3 -I scripts/bench/footprint.py --sample             # + how well each big file packs
    python3 -I scripts/bench/footprint.py --stack              # + memory of the running containers
    ssh owm@<box> 'cd openwebmap && python3 -I - --stack' < scripts/bench/footprint.py

It only reads: file sizes (symlinks followed), with --sample 16 chunks of 4 MiB per big file
through `zstd -3` and `lz4` (what a compressing file system or a packed format would save),
with --stack the compose containers' cgroup memory (anonymous = the process, file = page
cache charged to it; docs/hosting.md#a-16-gb-box says what that leaves out).

The projection scales each component by what it is built from: the OSM extracts (routing
graph, overlays, offline regions), the Photon dumps (search index), or the size
`pmtiles extract --dry-run` gave for the scenario's box (basemap, terrain). The elevation
tiles are a build input since ADR 0017 (the serve host needs none): listed under inputs.
Timetables vary by feed. Transit lines come from the OSM road extract. The scenario inputs are
download sizes measured on 2026-12-10 (Geofabrik, GraphHopper's Photon dumps, Protomaps
build 20261210, Mapterhorn z0-12): refresh them when they matter
(docs/research/2026-12-scale-limits.md says how).
"""

import argparse
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tarfile

GB = 1e9
# inputs per scenario, GB: OSM extracts, Photon dumps, basemap and terrain extract of the box
SCENARIOS = {
    "DE NL BE LU": {"pbf": 7.07, "photon": 3.42, "basemap": 9.4, "terrain": 1.5},
    "+ AT CH": {"pbf": 8.44, "photon": 4.02, "basemap": 13.0, "terrain": 2.4},
    "+ FR DK CZ PL": {"pbf": 17.16, "photon": 6.88, "basemap": 28.0, "terrain": 6.9},
    "Europe": {"pbf": 35.72, "photon": 13.46, "basemap": 43.0, "terrain": 18.0},
}
BASE = "+ AT CH"  # current region including Liechtenstein
# Independent of data/ and of changes to the configured region. Inputs and
# measurement dates: docs/research/2026-12-country-capacity.md.
REFERENCE = {
    "Seven": {"pbf": 8.445899, "photon": 4.014430, "basemap": 12.602305171, "terrain": 2.402046292},
    "Twelve": {"pbf": 17.168281, "photon": 6.884502, "basemap": 28.0, "terrain": 7.2},
    "Twenty": {"pbf": 18.815332, "photon": 7.521786, "basemap": 28.0, "terrain": 7.2},
    "Europe": SCENARIOS["Europe"],
}
# component -> what it scales with (None: constant, "feeds": not projected)
SCALES = {
    "basemap": "basemap",
    "world overview": None,
    "terrain": "terrain",
    "overlays": "pbf",
    "extra POI tiles": "pbf",
    "Overture search input": "pbf",
    "road shields": "basemap",
    "hikes and places": "pbf",
    "transit lines": "pbf",
    "routing tiles": "pbf",
    "routing admins": "pbf",
    "routing support files": None,
    "live traffic archive": "pbf",
    "search index": "photon",
    "timetable": "feeds",
    "offline: maps": "pbf",
    "offline: extra POIs": "pbf",
    "offline: routing": "pbf",
    "offline: routing, packed": "pbf",
    "offline: search": "photon",
    # (recipes, ADR 0018: the routing tiles packed once, and archives kept for older builds)
    "offline: packed store": "pbf",
    "offline: old archives": "pbf",
}
SERVE_DISK_GB = 320  # openwebmap.org (netcup VPS Lite 3)


def size(path):
    """Bytes of a file, or of every file under a directory (symlinks followed)."""
    if os.path.isfile(path):
        return os.path.getsize(path)
    total = 0
    for root, _dirs, files in os.walk(path, followlinks=True):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                pass
    return total


def pinned_regions(directory, archives):
    """Which listed builds still read the old map, graph or packed graph?"""
    try:
        regions = json.loads((directory / "regions.json").read_bytes())["regions"]
        pins = set()
        for region in regions:
            name = f"{region['id']}.{region['built']}"
            for suffix in ("pmtiles", "pois.pmtiles", "routing.tar", "routing.tar.gz"):
                recipe = directory / f"{name}.{suffix}.virtual"
                if recipe.is_file():
                    with recipe.open("rb") as f:
                        sources = json.loads(f.readline())["sources"]
                    if any(source["path"] in archives for source in sources):
                        pins.add(region["id"])
        return sorted(pins)
    except (OSError, ValueError, KeyError, TypeError):
        # A concurrent publication may have replaced the files while we read.
        return None


def measure(data):
    j = lambda *p: os.path.join(data, *p)  # noqa: E731
    c, detail = {}, {}
    c["basemap"] = size(j("tiles/basemap.pmtiles"))
    c["world overview"] = size(j("tiles/world-low.pmtiles"))
    c["terrain"] = size(j("tiles/terrain.pmtiles"))
    c["overlays"] = size(j("tiles/overlays.pmtiles")) + size(j("tiles/boundaries.pmtiles"))
    c["extra POI tiles"] = size(j("tiles/pois.pmtiles"))
    # Unlike the raw extracts this input is also shipped to the serving host.
    c["Overture search input"] = size(j("overture/search/places.jsonl"))
    c["road shields"] = size(j("tiles/shields.pmtiles"))
    c["transit lines"] = size(j("tiles/transit.pmtiles"))
    c["hikes and places"] = size(j("geocoder/venues.geojsonl")) + sum(
        size(j("tiles", name))
        for name in ("lez.geojson", "hiking-routes.json", "carparks.json", "junctions-cycling.json", "junctions-hiking.json")
    )
    c["routing tiles"] = size(j("valhalla/valhalla_tiles.tar"))
    c["routing admins"] = size(j("valhalla/admins.sqlite"))
    c["routing support files"] = sum(
        size(j("valhalla", name)) for name in ("timezones.sqlite", "default_speeds.json", "valhalla.json")
    )
    c["live traffic archive"] = size(j("valhalla/traffic.tar"))
    c["search index"] = size(j("geocoder/index"))
    c["timetable"] = size(j("transit/live"))
    off = j("tiles/offline")
    kinds = {
        ".pmtiles": "offline: maps",
        ".pois.pmtiles": "offline: extra POIs",
        ".routing.tar": "offline: routing",
        ".routing.tar.gz": "offline: routing, packed",
        ".search.sqlite": "offline: search",
    }
    for k in list(kinds.values()) + ["offline: packed store", "offline: old archives"]:
        c[k] = 0
    regions, recipes = set(), 0
    if os.path.isdir(off):
        for name in os.listdir(off):
            # a recipe (<file>.virtual) counts as its file: what it costs on disk
            base = name.removesuffix(".virtual")
            for suffix, k in sorted(kinds.items(), key=lambda s: -len(s[0])):
                if base.endswith(suffix):
                    c[k] += os.path.getsize(os.path.join(off, name))
                    regions.add(name.split(".")[0])
                    recipes += base != name
                    break
    # the main archives the recipes read: links to the live ones cost nothing, links to older
    # ones (kept for builds still listed) and the packed routing tiles do
    sources = os.path.join(off, ".sources")
    if os.path.isdir(sources):
        live = set()
        old = set()
        graph = j("valhalla/valhalla_tiles.tar")
        for f in (graph, j("tiles/basemap.pmtiles"), j("tiles/pois.pmtiles")):
            try:
                st = os.stat(f)
                live.add((st.st_dev, st.st_ino))
            except OSError:
                pass
        for name in os.listdir(sources):
            path = os.path.join(sources, name)
            st = os.stat(path)
            if name.endswith((".packed", ".packed.idx")):
                # The sibling tar identifies the graph this store was packed from.
                tar = path.removesuffix(".idx").removesuffix(".packed")
                if os.path.isfile(tar) and os.path.isfile(graph) and os.path.samefile(tar, graph):
                    c["offline: packed store"] += st.st_size
                    continue
            elif (st.st_dev, st.st_ino) in live:
                continue
            c["offline: old archives"] += st.st_size
            old.add(f".sources/{name}")
        if old:
            detail["regions using old archives"] = pinned_regions(Path(off), old)
    detail["offline regions"] = len(regions)
    detail["offline recipes"] = recipes
    # A retry can leave several GB in the private download directories.
    # A fresh file linked from the normal cache takes no extra space.
    seen = set()

    def input_size(paths):
        total = 0
        for path in paths:
            if not path.is_file():
                continue
            st = path.stat()
            key = st.st_dev, st.st_ino
            if key not in seen:
                total += st.st_size
                seen.add(key)
        return total

    root = Path(data)
    inputs = {
        "OSM extracts": input_size(root.glob("osm/*-latest.osm.pbf")),
        "merged OSM": input_size([root / "valhalla/region.osm.pbf"]),
        "OSM merge downloads": input_size(root.glob("osm/.merge/*")),
        "Photon dumps": input_size(root.glob("photon/*.jsonl.zst")),
        "Photon import downloads": input_size(root.glob("photon/.import/*")),
        "address registers": size(j("addresses")),
        "Overture map input": size(j("overture/places.geojsonl")),
        "offline Wikipedia cache": size(j("offline-wiki")),
        "timetable feeds": size(j("transit/feeds")),
        # the routing graph's heights (build-routing.sh); kept on the build host (ADR 0017)
        "elevation tiles": size(j("valhalla-elevation")),
    }
    tar = j("valhalla/valhalla_tiles.tar")
    if os.path.isfile(tar):
        levels = {}
        with tarfile.open(tar) as t:
            for m in t:
                level = m.name.split("/")[0]
                if level in ("0", "1", "2"):
                    levels[level] = levels.get(level, 0) + m.size
        detail["routing tiles by level"] = levels
    idx = j("geocoder/index")
    if os.path.isdir(idx):
        detail["search index files"] = {n: size(os.path.join(idx, n)) for n in sorted(os.listdir(idx))}
    return {"components": c, "inputs": inputs, "detail": detail}


def big_files(data):
    j = lambda *p: os.path.join(data, *p)  # noqa: E731
    files = [j("valhalla/valhalla_tiles.tar"), j("valhalla/traffic.tar"), j("transit/live/tt.bin"), j("tiles/basemap.pmtiles")]
    for d in ("geocoder/index", "valhalla-elevation"):
        found = []
        for root, _dirs, names in os.walk(j(d), followlinks=True):
            found += [os.path.join(root, n) for n in names]
        found.sort(key=os.path.getsize, reverse=True)
        files += found[: 4 if d == "geocoder/index" else 1]
    return [f for f in files if os.path.isfile(f) and os.path.getsize(f) > 16 << 20]


def sample(path, chunks=16, chunk=4 << 20):
    """Packed share of evenly spread chunks: {"zstd": 0.43, "lz4": 0.61}."""
    total = os.path.getsize(path)
    out = {}
    for tool, args in (("zstd", ["zstd", "-3", "-c", "-q"]), ("lz4", ["lz4", "-c", "-q"])):
        read = packed = 0
        try:
            with open(path, "rb") as f:
                for i in range(chunks):
                    f.seek(max(0, (total - chunk) * i // max(1, chunks - 1)))
                    block = f.read(chunk)
                    read += len(block)
                    packed += len(subprocess.run(args, input=block, capture_output=True, check=True).stdout)
        except (OSError, subprocess.CalledProcessError):
            continue
        out[tool] = round(packed / read, 3) if read else None
    return out


def cgroup_memory(path):
    """Memory in bytes and lifetime event counts from one cgroup v2 directory."""
    stat = dict(line.split() for line in (path / "memory.stat").read_text().splitlines())
    events = dict(line.split() for line in (path / "memory.events").read_text().splitlines())
    limit = (path / "memory.max").read_text().strip()
    return {
        "anon": int(stat["anon"]),
        "file": int(stat["file"]),
        "current": int((path / "memory.current").read_text()),
        "peak": int((path / "memory.peak").read_text()),
        "limit": None if limit == "max" else int(limit),
        "events": {key: int(events[key]) for key in ("max", "oom", "oom_kill")},
    }


def host_memory(path):
    """Linux reports kB in /proc/meminfo, each equal to 1024 bytes."""
    fields = {}
    for line in path.read_text().splitlines():
        key, value = line.split(":", 1)
        if key in ("MemTotal", "MemAvailable", "SwapTotal", "SwapFree"):
            fields[key] = int(value.split()[0]) * 1024
    return {
        "total": fields["MemTotal"],
        "available": fields["MemAvailable"],
        "swap_used": fields["SwapTotal"] - fields["SwapFree"],
    }


def stack():
    """Memory of the compose containers. A restart resets the cgroup counters."""
    try:
        ids = subprocess.run(
            ["docker", "ps", "--filter", "label=com.docker.compose.project", "--format", "{{.ID}} {{.Label \"com.docker.compose.service\"}}"],
            capture_output=True, text=True, check=True,
        ).stdout.split("\n")
    except (OSError, subprocess.CalledProcessError):
        return {}
    out = {}
    for row in filter(None, ids):
        cid, service = row.split(" ", 1)
        inspected = subprocess.run(
            ["docker", "inspect", "-f", "{{.Id}} {{.State.StartedAt}}", cid], capture_output=True, text=True
        ).stdout.split()
        if len(inspected) != 2:
            continue  # removed during inspection
        full, started = inspected
        for base in (f"/sys/fs/cgroup/system.slice/docker-{full}.scope", f"/sys/fs/cgroup/docker/{full}"):
            try:
                memory = cgroup_memory(Path(base))
            except OSError:
                continue
            out[service] = {**memory, "started": started}
            break
    return out


def report_memory(now, before):
    if "host_memory" in now:
        host = now["host_memory"]
        print(f"\nHost memory: {host['available'] / 2**20:.0f} MiB available of "
              f"{host['total'] / 2**20:.0f} MiB, {host['swap_used'] / 2**20:.0f} MiB swap used")
    if not now["stack"]:
        print("No container memory readings. Check Docker access and cgroup v2.")
        return
    print("Container memory in MiB and events since start. +counts are changes since --compare.")
    print(f"{'container':15}{'anon':>8}{'file':>8}{'current':>9}{'peak':>8}{'limit':>8}"
          f"{'max':>10}{'oom':>7}{'kills':>7}")
    for name, m in sorted(now["stack"].items()):
        row = f"{name:15}"
        for key in ("anon", "file", "current", "peak", "limit"):
            width = 9 if key == "current" else 8
            row += f"{m[key] / 2**20:{width}.0f}" if m[key] is not None else f"{'-':>{width}}"
        previous = (before or {}).get("stack", {}).get(name, {})
        old = previous.get("events", {}) if previous.get("started") == m["started"] else {}
        for key, width in [("max", 10), ("oom", 7), ("oom_kill", 7)]:
            n = m["events"][key]
            row += f"{n - old[key]:+{width}}" if key in old and old[key] <= n else f"{n:{width}}"
        print(row)


def gb(n):
    return f"{n / GB:7.2f}"


def update_budget(projected, dumps, recipes, capacity):
    """Estimate a full monthly update at the target size on a serve host.

    All quantities are bytes. Include a terrain refresh, search on the serve host
    (v3 import guard in remote-build.sh), and a clean start without older pinned
    generations. The remaining disk has to cover the explicitly excluded data.
    """
    live = sum(projected.values())
    gib = 1024**3
    search = projected["search index"]
    offline = sum(v for k, v in projected.items() if k.startswith("offline:"))
    # Before swap every generated file apart from offline downloads is staged.
    # Building the shields can additionally need the SQLite input to conversion.
    # Allow twice the result's size for that input including its indexes.
    staged = live - offline
    shields = 2 * projected["road shields"]
    # remote-build.sh checks twice. Before the download it requires room for
    # 2 indexes + 6 GiB. Afterwards it reserves 2.5 × dumps for the import
    # (including an OSM-only base for comparing the address registers).
    preflight = 2 * search + 6 * gib
    importing = max(search, 2.5 * dumps)
    # After swap the recipes pin the previous basemap, extra POIs and graph. The old offline
    # search indexes and packed store also live until the new catalogue is ready.
    pinned = projected["basemap"] + projected["routing tiles"] + projected.get("extra POI tiles", 0)
    publishing = offline + (pinned if recipes else 0)
    # The shield build and search import share a lock. Fetch can overlap
    # an import, but always waits for the shields and terrain to finish.
    # Budget a full tile extract during the shield build.
    tiles = sum(projected[k] for k in ("basemap", "world overview", "road shields", "terrain"))
    tiling = search + tiles + shields
    parallel = max(preflight, publishing, tiling, staged - search + importing)
    serial = max(preflight, publishing, tiling, staged, importing)
    # SEARCH_KEEP_DUMPS=0 still needs the complete set through the checked
    # search build. A retry can already have those downloads at preflight.
    released = max(dumps + max(preflight, importing), publishing, tiling, staged)
    margin = 5 * gib  # DISK_MARGIN_GB default in remote-build.sh
    return {
        "served": live,
        "cached Photon dumps": dumps,
        "search preflight": preflight,
        "staged before swap": staged,
        "staged during import": staged - search + importing,
        "pinned during offline build": publishing,
        "parallel incl. margin": live + dumps + parallel + margin,
        "serial incl. margin": live + dumps + serial + margin,
        "serial, release dumps": live + released + margin,
        "left for other data (serial)": capacity - live - dumps - serial - margin,
        "left after release (serial)": capacity - live - released - margin,
    }


def reference_components(target):
    """Scale the 20 December seven-country snapshot. Target inputs are decimal GB."""
    seven = REFERENCE["Seven"]
    measured = {
        "world overview": 566_198_172,
        "overlays": 831_017_034,
        "extra POI tiles": 102_191_294,
        "Overture search input": 722_845_077,
        "road shields": 249_925_840,
        "transit lines": 94_746_472,
        "hikes and places": 41_259_276,
        "routing tiles": 8_404_428_800,
        "routing admins": 34_795_520,
        "routing support files": 125_884_106,
        "live traffic archive": 764_661_760,
        "search index": 4_056_318_445,
        "offline: search": 2_921_201_664,
        "offline: packed store": 3_515_490_381,
    }
    # Keep both legacy downloads, including their search files, at their real size.
    # Only the seventeen configured regions share the graph and map archives.
    result = {
        "basemap": target["basemap"] * GB,
        "terrain": target["terrain"] * GB,
        "offline: standalone": 518_440_016 + 10_551_296,
        "offline: recipes": 7_698_739 * target["pbf"] / seven["pbf"],
    }
    for key, size in measured.items():
        scale = SCALES[key]
        result[key] = size if scale is None else size * target[scale] / seven[scale]
    return result


def report_budgets(scenarios, projections, recipes, disk_gb):
    budgets = [
        update_budget(p, scenario["photon"] * GB, recipes, disk_gb * GB)
        for scenario, p in zip(scenarios.values(), projections)
    ]
    print("\nMonthly budget at each size, GB (estimates, SEARCH_ON=serve, including a terrain refresh)")
    print(f"{'':28}" + "".join(f"{n:>15}" for n in scenarios))
    for key in budgets[0]:
        print(f"{key:28}" + "".join(f"{gb(b[key]):>15}" for b in budgets))
    print("Each update includes a 5 GiB margin. The temporary stages do not add together.")
    print("Release dumps with UPDATE_SERIAL=1 SEARCH_KEEP_DUMPS=0. Existing caches stay on disk.")
    print("Allow separately for the OS, containers, timetables and imports, registers, caches,")
    print("earlier pinned archives, interrupted jobs and any regions still missing here.")


def report(now, before=None, disk_gb=SERVE_DISK_GB):
    c = now["components"]
    pbf = now["inputs"]["OSM extracts"] or SCENARIOS[BASE]["pbf"] * GB
    print(f"{'component':28}{'GB':>8}{'per GB of OSM':>15}" + (f"{'before':>9}{'change':>9}" if before else ""))
    for k, v in c.items():
        row = f"{k:28}{gb(v)} {v / pbf:14.2f}"
        if before:
            b = before["components"].get(k, 0)
            row += f"  {gb(b)}" + (f"{100 * (v - b) / b:+8.0f}%" if b else "        ")
        print(row)
    total = sum(c.values())
    row = f"{'all served data':28}{gb(total)} {total / pbf:14.2f}"
    if before:
        b = sum(before["components"].values())
        row += f"  {gb(b)}" + (f"{100 * (total - b) / b:+8.0f}%" if b else "")
    print(row)
    d = now["detail"]
    if "regions using old archives" in d:
        pins = d["regions using old archives"]
        if pins is None:
            print("Could not read which listed regions still require old archives. Recheck after publication.")
        elif pins:
            print("Listed downloads using old archives: " + ", ".join(pins))
        else:
            print("No listed region references the old archives. Check for an unfinished offline build.")
    if c["routing tiles"] and c["offline: routing"]:
        print(
            f"\n{d['offline regions']} offline regions; their routing tiles are "
            f"{c['offline: routing'] / c['routing tiles']:.1f}x the graph they are cut from, "
            f"their maps {c['offline: maps'] / max(1, c['basemap']):.1f}x the basemap"
            + (f" ({d['offline recipes']} of their files are recipes, ADR 0018)" if d.get("offline recipes") else "")
        )
    if "routing tiles by level" in d:
        print("routing tiles by level: " + ", ".join(f"{k}: {v / GB:.2f} GB" for k, v in sorted(d["routing tiles by level"].items())))
    if "search index files" in d:
        big = sorted(d["search index files"].items(), key=lambda kv: -kv[1])[:5]
        print("search index: " + ", ".join(f"{k} {v / GB:.2f} GB" for k, v in big))
    print("inputs: " + ", ".join(f"{k} {v / GB:.2f} GB" for k, v in now["inputs"].items()))
    if now["inputs"].get("elevation tiles") and not any(
        now["inputs"].get(k) for k in ("OSM extracts", "merged OSM", "OSM merge downloads")
    ):
        # a host that builds no graph: the table above no longer counts them, the disk still does
        print(
            f"  {now['inputs']['elevation tiles'] / GB:.2f} GB of elevation tiles on a host without OSM extracts: "
            "serving needs none (ADR 0017). Keep them on hosts that build the graph."
        )

    print(f"\nprojection, GB (baseline {BASE}, serve host disk {disk_gb:g} GB)")
    names = list(SCENARIOS)
    print(f"{'component':28}" + "".join(f"{n:>15}" for n in names))
    projections = [{} for _ in names]
    base = SCENARIOS[BASE]
    for k, v in c.items():
        scale = SCALES[k]
        if scale == "feeds" or k == "offline: old archives":
            continue
        cells = []
        for i, n in enumerate(names):
            f = 1 if scale is None else SCENARIOS[n][scale] / base[scale]
            projections[i][k] = v * f
            cells.append(gb(v * f))
        print(f"{k:28}" + "".join(f"{x:>15}" for x in cells))
    print(f"{'served subtotal':28}" + "".join(f"{gb(sum(p.values())):>15}" for p in projections))
    feeds = sum(v for k, v in c.items() if SCALES[k] == "feeds")
    print(f"Timetables vary per feed ({feeds / GB:.2f} GB here).")
    missing = [k for k in ("basemap", "terrain", "routing tiles", "search index", "road shields") if not c[k]]
    if not d["offline regions"] or not c["offline: search"] or (d["offline recipes"] and not c["offline: packed store"]):
        missing.append("current offline data")
    if missing:
        print("No monthly estimate without " + ", ".join(missing))
    else:
        report_budgets(SCENARIOS, projections, d["offline recipes"], disk_gb)

    if now.get("sample"):
        print("\npacked share of sampled chunks (1.00 = does not pack)")
        for path, s in now["sample"].items():
            # (a tool that isn't installed has no number: 0.00 would read as "packs to nothing")
            share = {t: f"{s[t]:.2f}" if t in s else " n/a" for t in ("zstd", "lz4")}
            print(f"  {path:52} zstd -3 {share['zstd']}   lz4 {share['lz4']}")
    if "stack" in now:
        report_memory(now, before)


def main():
    global BASE
    here = os.path.dirname(os.path.abspath(sys.argv[0])) if sys.argv[0] not in ("", "-") else os.getcwd()
    default = os.path.join(here, "..", "..", "data") if sys.argv[0] not in ("", "-") else "data"
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--data", help="data directory to measure (default: data/ in the checkout)")
    ap.add_argument("--reference", action="store_true", help="estimate from the December 2026 study without local data")
    ap.add_argument("--json", help="write the numbers to this file")
    ap.add_argument("--compare", help="numbers of an earlier run (--json)")
    ap.add_argument("--disk-gb", type=float, default=SERVE_DISK_GB, help="serve filesystem capacity in decimal GB")
    ap.add_argument(
        "--scenario",
        nargs=5,
        metavar=("NAME", "OSM", "PHOTON", "BASEMAP", "TERRAIN"),
        action="append",
        default=[],
        help="add or update a scenario with totals in decimal GB (extracts, dumps and both PMTiles dry runs)",
    )
    ap.add_argument("--sample", action="store_true")
    ap.add_argument("--stack", action="store_true")
    ap.add_argument(
        "--base",
        help="the scenario the data here holds: the projection scales from it (after an "
        "expansion the data is no longer the first one)",
    )
    a = ap.parse_args()
    if not math.isfinite(a.disk_gb) or a.disk_gb <= 0:
        ap.error("--disk-gb must be positive")
    scenarios = REFERENCE.copy() if a.reference else SCENARIOS
    for name, *inputs in a.scenario:
        try:
            values = list(map(float, inputs))
        except ValueError:
            ap.error("--scenario requires a name and four sizes in GB")
        if not name.strip() or not all(math.isfinite(v) and v > 0 for v in values):
            ap.error("--scenario requires a name and four positive sizes in GB")
        scenarios[name] = dict(zip(("pbf", "photon", "basemap", "terrain"), values))
    if a.reference:
        if a.base or a.data or a.compare or a.json or a.sample or a.stack:
            ap.error("--reference only takes --scenario and --disk-gb")
        print(f"Reference estimates from December 2026, assuming {a.disk_gb:g} GB of usable disk.")
        print("No host measurements taken by this command. See docs/research/2026-12-country-capacity.md.")
        print("Based on the seven-country files served on 20 December, including Overture and offline downloads.")
        report_budgets(scenarios, map(reference_components, scenarios.values()), True, a.disk_gb)
        return
    if a.base is not None and a.base not in SCENARIOS:
        ap.error("--base must be a scenario name (" + ", ".join(SCENARIOS) + ")")
    BASE = a.base or BASE
    a.data = a.data or os.path.normpath(default)
    now = measure(a.data)
    if a.sample:
        now["sample"] = {os.path.relpath(f, a.data): sample(f) for f in big_files(a.data)}
    if a.stack:
        now["stack"] = stack()
        try:
            now["host_memory"] = host_memory(Path("/proc/meminfo"))
        except (OSError, KeyError):
            pass
    before = json.load(open(a.compare, encoding="utf-8")) if a.compare else None
    report(now, before, a.disk_gb)
    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump(now, f, indent=1)


if __name__ == "__main__":
    main()
