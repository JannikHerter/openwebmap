#!/usr/bin/env python3
"""Graph bytes per level 0 cell of a valhalla_tiles.tar: python3 -I cells.py <tar>"""
import collections, sys, tarfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from tileset import COLS, cell
c = collections.Counter()
with tarfile.open(sys.argv[1]) as t:
    for m in t:
        n = m.name.lstrip("./")
        if n.endswith(".gph"):
            c[cell(int(n[0]) | int("".join(n[2:-4].split("/"))) << 3)] += m.size
total = sum(c.values())
for k, v in c.most_common():
    print(f"{k % COLS[0] * 4 - 180:4} E {k // COLS[0] * 4 - 90:3} N {v / 1e6:8.1f} MB {v / total:6.1%}")
