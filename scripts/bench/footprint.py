#!/usr/bin/env python3
"""What the map data costs per component, and what it would cost for a bigger region.

The yardstick for "does this change let us add countries": run it before and after, on a
dev machine or on the serve host, and compare.

    python3 -I scripts/bench/footprint.py                      # data/ of this checkout
    python3 -I scripts/bench/footprint.py --json before.json   # keep the numbers
    python3 -I scripts/bench/footprint.py --compare before.json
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
tiles are a build input since ADR 0017 (the serve host needs none): listed under inputs. Timetables are per feed and not projected. The scenario inputs are
download sizes measured on 2026-12-10 (Geofabrik, GraphHopper's Photon dumps, Protomaps
build 20261210, Mapterhorn z0-12): refresh them when they matter
(docs/research/2026-12-scale-limits.md says how).
"""

import argparse
import json
import os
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
BASE = "DE NL BE LU"
# component -> what it scales with (None: constant, "feeds": not projected)
SCALES = {
    "basemap": "basemap",
    "world overview": None,
    "terrain": "terrain",
    "overlays": "pbf",
    "routing tiles": "pbf",
    "live traffic archive": "pbf",
    "search index": "photon",
    "timetable": "feeds",
    "offline: maps": "pbf",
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


def stored(path):
    """What a file or a folder takes, with its packed files (scripts/data/packed-files.sh: links
    into the mounted <dir>/packed) counted as what they are packed in: <dir>/packed.erofs."""
    if os.path.islink(path) and os.readlink(path).startswith("packed/"):
        return size(os.path.join(os.path.dirname(path), "packed.erofs"))
    image = os.path.join(path, "packed.erofs")
    if not os.path.isfile(image):
        return size(path)
    return size(image) + sum(
        size(e.path)
        for e in os.scandir(path)
        if e.name not in ("packed", "packed.erofs")
        and not (e.is_symlink() and os.readlink(e.path).startswith("packed/"))
    )


def measure(data):
    j = lambda *p: os.path.join(data, *p)  # noqa: E731
    c, detail = {}, {}
    c["basemap"] = size(j("tiles/basemap.pmtiles"))
    c["world overview"] = size(j("tiles/world-low.pmtiles"))
    c["terrain"] = size(j("tiles/terrain.pmtiles"))
    c["overlays"] = size(j("tiles/overlays.pmtiles")) + size(j("tiles/boundaries.pmtiles"))
    c["routing tiles"] = stored(j("valhalla/valhalla_tiles.tar"))
    # (sparse since the swap digs holes where it is zero: build-routing.sh)
    traffic = j("valhalla/traffic.tar")
    c["live traffic archive"] = min(size(traffic), os.stat(traffic).st_blocks * 512) if os.path.isfile(traffic) else 0
    c["search index"] = size(j("geocoder/index"))
    c["timetable"] = stored(j("transit/live"))
    off = j("tiles/offline")
    kinds = {
        ".pmtiles": "offline: maps",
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
        for f in (j("valhalla/valhalla_tiles.tar"), j("tiles/basemap.pmtiles")):
            try:
                st = os.stat(f)
                live.add((st.st_dev, st.st_ino))
            except OSError:
                pass
        for name in os.listdir(sources):
            path = os.path.join(sources, name)
            st = os.stat(path)
            if name.endswith((".packed", ".packed.idx")):
                c["offline: packed store"] += st.st_size
            elif (st.st_dev, st.st_ino) not in live:
                c["offline: old archives"] += st.st_size
    detail["offline regions"] = len(regions)
    detail["offline recipes"] = recipes
    # inputs the builds start from (a serve host has none of them)
    inputs = {
        "OSM extracts": 0,
        "Photon dumps": 0,
        "timetable feeds": size(j("transit/feeds")),
        # the routing graph's heights (build-routing.sh); kept on the build host (ADR 0017)
        "elevation tiles": size(j("valhalla-elevation")),
    }
    if os.path.isdir(j("osm")):
        inputs["OSM extracts"] = sum(
            os.path.getsize(j("osm", n)) for n in os.listdir(j("osm")) if n.endswith("-latest.osm.pbf")
        )
    if os.path.isdir(j("photon")):
        inputs["Photon dumps"] = sum(
            os.path.getsize(j("photon", n)) for n in os.listdir(j("photon")) if n.endswith(".jsonl.zst")
        )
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


def stack():
    """Memory of the compose containers, bytes: {"valhalla": {"anon": …, "file": …, "peak": …}}."""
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
        full = subprocess.run(["docker", "inspect", "-f", "{{.Id}}", cid], capture_output=True, text=True).stdout.strip()
        for base in (f"/sys/fs/cgroup/system.slice/docker-{full}.scope", f"/sys/fs/cgroup/docker/{full}"):
            try:
                stat = dict(line.split() for line in open(f"{base}/memory.stat"))
                peak = open(f"{base}/memory.peak").read().strip()
                limit = open(f"{base}/memory.max").read().strip()
            except OSError:
                continue
            out[service] = {
                "anon": int(stat["anon"]),
                "file": int(stat["file"]),
                "peak": int(peak),
                "limit": None if limit == "max" else int(limit),
            }
            break
    return out


def gb(n):
    return f"{n / GB:7.2f}"


def report(now, before=None):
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
    if now["inputs"].get("elevation tiles") and not now["inputs"]["OSM extracts"]:
        # a host that builds no graph: the table above no longer counts them, the disk still does
        print(
            f"  {now['inputs']['elevation tiles'] / GB:.2f} GB of elevation tiles on a host without OSM extracts: "
            "serving needs none (ADR 0017), delete data/valhalla-elevation"
        )

    print(f"\nprojection, GB (serve host disk: {SERVE_DISK_GB} GB; an update stages the new versions next to the live ones)")
    names = list(SCENARIOS)
    print(f"{'component':28}" + "".join(f"{n:>15}" for n in names))
    totals = [0.0] * len(names)
    base = SCENARIOS[BASE]
    for k, v in c.items():
        scale = SCALES[k]
        if scale == "feeds":  # per feed, not per scenario: named below the table
            continue
        cells = []
        for i, n in enumerate(names):
            f = 1 if scale is None else SCENARIOS[n][scale] / base[scale]
            totals[i] += v * f
            cells.append(gb(v * f))
        print(f"{k:28}" + "".join(f"{x:>15}" for x in cells))
    print(f"{'all (without timetables)':28}" + "".join(f"{gb(t):>15}" for t in totals))
    feeds = sum(v for k, v in c.items() if SCALES[k] == "feeds")
    print(f"timetables (per feed, not projected): {feeds / GB:.2f} GB today")

    if now.get("sample"):
        print("\npacked share of sampled chunks (1.00 = does not pack)")
        for path, s in now["sample"].items():
            # (a tool that isn't installed has no number: 0.00 would read as "packs to nothing")
            share = {t: f"{s[t]:.2f}" if t in s else " n/a" for t in ("zstd", "lz4")}
            print(f"  {path:52} zstd -3 {share['zstd']}   lz4 {share['lz4']}")
    if now.get("stack"):
        print(f"\n{'container':12}{'process MB':>12}{'cache MB':>10}{'peak MB':>9}{'limit MB':>10}")
        for name, m in sorted(now["stack"].items()):
            limit = f"{m['limit'] / 2**20:10.0f}" if m["limit"] else "         -"
            print(f"{name:12}{m['anon'] / 2**20:12.0f}{m['file'] / 2**20:10.0f}{m['peak'] / 2**20:9.0f}{limit}")


def main():
    global BASE
    here = os.path.dirname(os.path.abspath(sys.argv[0])) if sys.argv[0] not in ("", "-") else os.getcwd()
    default = os.path.join(here, "..", "..", "data") if sys.argv[0] not in ("", "-") else "data"
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--data", default=os.path.normpath(default))
    ap.add_argument("--json", help="write the numbers to this file")
    ap.add_argument("--compare", help="numbers of an earlier run (--json)")
    ap.add_argument("--sample", action="store_true")
    ap.add_argument("--stack", action="store_true")
    ap.add_argument(
        "--base",
        choices=list(SCENARIOS),
        default=BASE,
        help="the scenario the data here holds: the projection scales from it (after an "
        "expansion the data is no longer the first one)",
    )
    a = ap.parse_args()
    BASE = a.base
    now = measure(a.data)
    if a.sample:
        now["sample"] = {os.path.relpath(f, a.data): sample(f) for f in big_files(a.data)}
    if a.stack:
        now["stack"] = stack()
    before = json.load(open(a.compare, encoding="utf-8")) if a.compare else None
    report(now, before)
    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump(now, f, indent=1)


if __name__ == "__main__":
    main()
