#!/usr/bin/env python3
"""Runs engine/tools/graph-pack on a Valhalla graph that doesn't fit into memory, box by box.

    python3 -I scripts/bench/pack-boxes.py <valhalla_tiles.tar> <graph-pack> <out> [side by side: 3] [GB of memory: 12]

The boxes are Valhalla's own 4-degree tiles (level 0, from -180,-90), so none cuts a tile of any level. One
with more edges than half the memory holds is cut into four. The largest go first, and a box starts when the
memory it will need (BYTES per edge) is free. A box that fails doesn't stop the others.

<out>/<west>_<south>_<degrees>.txt is graph-pack's output, <out>/boxes.json what ran: edges by the tiles'
headers (shortcuts too), exit code, seconds, peak memory. Ends with 1 if a box failed, or if the boxes
together don't have every edge of the graph.
"""

import json
import os
import re
import signal
import struct
import subprocess
import sys
import tarfile
import time
from collections import defaultdict
from pathlib import Path

SIZE = [4.0, 1.0, 0.25]
BYTES = 160  # (India: 110, without elevation)
JUNCTIONS, WAYS = "1024", "4096"


def tiles(path):
    """(west, south, directed edges) of each tile, from its header."""
    fd = os.open(path, os.O_RDONLY)
    with tarfile.open(path) as t:
        for m in t:
            if not m.name.endswith(".gph"):
                continue
            h = os.pread(fd, 48, m.offset_data)
            (word,), (counts,) = struct.unpack_from("<Q", h, 0), struct.unpack_from("<Q", h, 40)
            size, tile = SIZE[word & 7], (word & 0x1FFFFFF) >> 3
            columns = int(360 / size)
            yield tile % columns * size - 180, tile // columns * size - 90, counts >> 21 & 0x1FFFFF
    os.close(fd)


def anon(pid):
    try:
        return int(re.search(r"RssAnon:\s+(\d+)", Path(f"/proc/{pid}/status").read_text())[1]) * 1024
    except (OSError, TypeError):  # (it has just ended)
        return 0


def main():
    tar, packer, out = sys.argv[1], sys.argv[2], Path(sys.argv[3])
    side_by_side = int(sys.argv[4]) if len(sys.argv) > 4 else 3
    memory = float(sys.argv[5]) * 1e9 if len(sys.argv) > 5 else 12e9
    out.mkdir(parents=True)
    whole, halves, total = defaultdict(int), defaultdict(int), 0
    for west, south, edges in tiles(tar):
        total += edges
        # (south: the grid starts at -90, which is no multiple of 4)
        whole[(west + 180) // 4 * 4 - 180, (south + 90) // 4 * 4 - 90] += edges
        halves[(west + 180) // 2 * 2 - 180, (south + 90) // 2 * 2 - 90] += edges
    todo = []
    for (w, s), edges in whole.items():
        if not edges:
            continue
        if edges * BYTES <= memory / 2:
            todo.append((edges, w, s, 4))
        else:
            todo += [(halves[w + x, s + y], w + x, s + y, 2) for x in (0, 2) for y in (0, 2)]
    todo.sort(reverse=True)
    print(f"{total} directed edges with shortcuts in {len(todo)} boxes", flush=True)

    running, done, used = {}, [], 0.0
    while todo or running:
        for b in list(todo):
            need = b[0] * BYTES + 0.2e9
            if len(running) >= side_by_side or (running and used + need > memory):
                continue
            todo.remove(b)
            edges, w, s, d = b
            name = f"{w:g}_{s:g}_{d}"
            box = f"{w:g},{s:g},{w + d:g},{s + d:g}"
            log = open(out / f"{name}.txt", "w")
            p = subprocess.Popen([packer, tar, box, JUNCTIONS, WAYS], stdout=log, stderr=subprocess.STDOUT,
                                 env={**os.environ, "RUST_BACKTRACE": "1"})
            log.close()
            running[p.pid] = {"name": name, "box": box, "edges": edges, "need": need, "start": time.time(), "anon": 0}
            used += need
        time.sleep(0.2)
        for pid, r in list(running.items()):
            r["anon"] = max(r["anon"], anon(pid))
            got, status, usage = os.wait4(pid, os.WNOHANG)
            if not got:
                continue
            del running[pid]
            used -= r.pop("need")
            code = os.waitstatus_to_exitcode(status)
            r |= {"exit": signal.Signals(-code).name if code < 0 else code, "seconds": round(time.time() - r.pop("start"), 1),
                  "cpu_s": round(usage.ru_utime + usage.ru_stime, 1)}
            done.append(r)
            print(f"{r['name']}: {r['edges']} edges, {r['seconds']} s, {r['anon'] / 1e9:.1f} GB, exit {r['exit']}", flush=True)

    # every edge is in one box: graph-pack's edges and the shortcuts it left out
    packed = 0
    for r in done:
        text = (out / f"{r['name']}.txt").read_text()
        m = re.search(r"(\d+) directed edges, without (\d+) shortcuts", text)
        r["read"] = int(m[1]) + int(m[2]) if m else None
        r["packed"] = "every bit of every road and junction is the same" in text and r["exit"] == 0
        packed += r["read"] or 0
    # (a cut box can have no roads at all: nothing to pack there)
    failed = [r for r in done if not r["packed"] and (r["edges"] or r["read"])]
    (out / "boxes.json").write_text(json.dumps({"directed_edges_with_shortcuts": total, "read": packed, "boxes": done}, indent=1))
    print(f"{len(done)} boxes, {len(failed)} failed; {packed} of {total} edges read")
    for r in failed:
        print(f"failed: {r['name']}, exit {r['exit']}")
    sys.exit(1 if failed or packed != total else 0)


if __name__ == "__main__":
    main()
