#!/usr/bin/env python3
"""withrt.py DIR [MORE.json]: DIR/config.yml with realtime (config-rt.yml), and with MORE's feeds {id: [address]} too."""
import json, re, sys
d = sys.argv[1]; L = open(f"{d}/config-rt.yml").read().split("\n"); more = json.load(open(sys.argv[2])) if len(sys.argv) > 2 else {}
out, n = [], 0
for l in L:
    out.append(l); m = re.fullmatch(r"    ([a-z0-9-]+):", l)
    if m and m[1] in more:
        assert "rt:" not in "\n".join(L).split(l + "\n")[1].split("\n    ")[0]
        out += ["      rt:"] + [f"        - url: http://transit:8096/internal/gtfs-rt/{m[1]}-{i}" for i in range(1, len(more[m[1]]) + 1)]; n += len(more[m[1]])
open(f"{d}/config.yml", "w").write("\n".join(out)); print(d, "addresses", sum("/internal/gtfs-rt/" in l for l in out), "of them more", n)
