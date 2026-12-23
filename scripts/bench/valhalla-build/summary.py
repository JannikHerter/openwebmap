#!/usr/bin/env python3
"""summary.py <build dir> ...: one row per stage of each build of scripts/bench/valhalla-build/run.sh (MB, CPU and wall seconds)."""
import os, sys
for w in sys.argv[1:]:
    md = os.path.join(w, "metrics")
    rows = []
    for f in sorted(os.listdir(md), key=lambda f: os.path.getmtime(os.path.join(md, f))):
        if not f.endswith(".txt"): continue
        d = {}
        for line in open(os.path.join(md, f)):
            for kv in line.split():
                if "=" in kv:
                    k, v = kv.split("=", 1); d[k] = v
        rows.append((f[:-4], d))
    print(f"== {os.path.basename(w)}")
    print(f"{'stage':20}{'rc':>3}{'wall s':>8}{'cpu s':>8}{'peak MB':>9}{'anon MB':>9}{'file MB':>9}{'mapped':>8}{'dirty':>8}{'read MB':>9}{'write MB':>9}{'disk MB':>9}{'dskpeak':>9}{'oom':>5}")
    tot = {"wall": 0, "cpu": 0}
    for s, d in rows:
        g = lambda k: float(d.get(k, 0) or 0)
        tot["wall"] += g("wall_s"); tot["cpu"] += g("cpu_usage_usec") / 1e6
        print(f"{s:20}{d.get('rc','?'):>3}{g('wall_s'):8.1f}{g('cpu_usage_usec')/1e6:8.1f}{g('memory_peak')/1e6:9.0f}{g('max_anon')/1e6:9.0f}{g('max_file')/1e6:9.0f}{g('max_file_mapped')/1e6:8.0f}{g('max_file_dirty')/1e6:8.0f}{g('io_rbytes')/1e6:9.0f}{g('io_wbytes')/1e6:9.0f}{g('disk_bytes')/1e6:9.0f}{g('max_disk')/1e6:9.0f}{d.get('events_oom_kill','0'):>5}")
    print(f"{'total':20}{'':>3}{tot['wall']:8.1f}{tot['cpu']:8.1f}")
