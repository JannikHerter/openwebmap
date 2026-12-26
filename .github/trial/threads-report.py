"""threads-report.py <out folder> [<variant> [<set>]]: main's Valhalla against #997's from the turns' raw answers (out/<n>-<variant>). Markdown."""
import glob, json, math, os, re, sys

GROUPS = [
    ("typing, a round", "typing round"), ("trips, all", "plan "), ("trips in a city", "plan in a city"), ("trips 30-300 km", "plan 30-300 km"),
    ("departures", "departures"), ("car < 30 km, now", "car < 30 km$"), ("car < 30 km, no time *", "car < 30 km, no time"),
    ("car 30-150 km, now", "car 30-150 km$"), ("car 30-150 km, no time *", "car 30-150 km, no time"),
    ("car 150-500 km, now", "car 150-500 km$"), ("car 150-500 km, no time *", "car 150-500 km, no time"),
    ("car 500-1000 km *", "car 500-1000 km"), ("car over 1000 km", "car over 1000 km"), ("always running *", "always running"),
    ("bike", "bike"), ("walk", "walk"), ("lanes, speed limits", "(lanes|speed limits)"), ("traffic match", "traffic match"), ("map tile", "map tile"),
]  # fmt: skip


def at(ms, p):
    ms = sorted(ms)
    return ms[min(len(ms), max(1, math.ceil(len(ms) * p / 100))) - 1] if ms else float("nan")


def num(x):
    return "" if x != x else f"{x:.1f}" if x < 10 else f"{x:,.0f}"


NEW = sys.argv[2] if len(sys.argv) > 2 else "new"
SET = sys.argv[3] if len(sys.argv) > 3 else "threads"
turns = {}
for folder in sorted(glob.glob(f"{sys.argv[1]}/[0-9]*-*")):
    n, variant = os.path.basename(folder).split("-")
    if variant in ("main", NEW) and os.path.exists(f"{folder}/{SET}.raw"):
        turns.setdefault(variant, {})[int(n)] = folder
raw = {f: [json.loads(x) for x in open(f"{f}/{SET}.raw") if x.strip()] for v in turns.values() for f in v.values()}
phases = list(dict.fromkeys(a["phase"] for f in raw.values() for a in f))
print(f"`*` starts the second thread. Milliseconds, main → #997 ({NEW}), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.")
for phase in phases:
    print(f"\n### {phase}\n\n| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for title, pattern in GROUPS:
        got = {}
        for variant, folders in turns.items():
            got[variant] = [{(a["name"], a["at"]): a["ms"] for a in raw[f] if a["phase"] == phase and re.match(pattern, a["kind"])} for f in folders.values()]
        a, b = ([x for t in got.get(v, []) for x in t.values()] for v in ("main", NEW))
        if not a or not b:
            continue
        pairs = [new[k] / old[k] for old, new in zip(got["main"], got[NEW]) for k in old if k in new and old[k] > 0]
        cells = [f"{num(at(a, p))} → {num(at(b, p))}" for p in (50, 95, 99, 100)]
        each = [" / ".join(num(at(list(t.values()), 95)) for t in got[v]) for v in ("main", NEW)]
        print(f"| {title} | {len(a)} / {len(b)} | " + " | ".join(cells + each) + f" | {f'{at(pairs, 50):.2f}' if pairs else ''} |")
    print()
    for variant, folders in turns.items():
        for n, f in folders.items():
            d = next(json.loads(x) for x in open(f"{f}/{SET}.jsonl") if json.loads(x)["label"] == phase)
            from datetime import datetime

            t0 = datetime.fromisoformat(d["startedAt"]).timestamp()
            own = [o for o in (json.loads(x) for x in open(f"{f}/own.jsonl")) if t0 <= o["t"] <= t0 + d["seconds"]]
            c, line = d["usage"]["containers"], ""
            if own:
                first, last = own[0], own[-1]
                line = f"own memory of Valhalla {max(o['own'] for o in own)} MB, threads {max(o['threads'] for o in own)}, waited for a core: " + ", ".join(
                    f"{b} {last[b][1] - first[b][1]:.1f} s" for b in ("valhalla", "motis", "geocoder", "transit") if b in last)
            errors = {k: v for k, v in (d.get("errors") or {}).items()}
            print(f"- turn {n} {variant}: cores busy {d['usage']['host']['busyS'] / d['seconds']:.2f}, CPU of Valhalla {c['valhalla']['cpuS']:.0f} s, MOTIS {c['motis']['cpuS']:.0f} s; {line}; "
                  f"read again {c['valhalla']['refaultMB']:.0f} MB, disk waits {c['valhalla']['majorFaults']}; killed {sum(x['oomKills'] for x in c.values())}, restarts {sum(x['restarts'] for x in c.values())}; errors {errors or 'none'}")
print("\n### Whole turns\n")
for variant, folders in turns.items():
    for n, f in folders.items():
        own = [json.loads(x) for x in open(f"{f}/own.jsonl")]
        killed = open(f"{f}/oom.txt").read().strip() or "nothing"
        print(f"- turn {n} {variant}: most own memory {max(o['own'] for o in own)} MB, most of the container {max(o['peak'] for o in own)} MB, most threads {max(o['threads'] for o in own)}; killed by the kernel: {killed}")
