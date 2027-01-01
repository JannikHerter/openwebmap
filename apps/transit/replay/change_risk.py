"""How often a change fails, from the counts of `transit-replay learn`: the table of apps/transit/src/changes.ts.

    python3 change_risk.py ch=<model>[,<model>…] de=<model>[,…] > ../src/change-risk.json
    python3 change_risk.py --compare ch=<learned> ch=<days after it>       # and the guess for places without a table
    python3 change_risk.py --pairs ch=<learned> <days after it…>           # against vehicles that really met there

--compare says how much the table moves from one month to the next, not whether it is right: both sides take the two vehicles for
independent. --pairs does say that: which departures were missed by who came with another vehicle of the same day.

The chance that the arriving vehicle is so much later than the next one that a change with this many minutes to spare fails, as foreseen
before the two start. As if one's delay said nothing about the other's, and as if none waited for the other.
"""
import json
import math
import random
import subprocess
import sys
from bisect import bisect_left, bisect_right
from collections import defaultdict

HEAD, STATES, AHEADS, BINS, LOW, STEP = 56, 16, 8, 202, -1200, 30  # as in src/model.rs
KINDS = ["long", "fast", "suburban", "regional", "tram", "bus", "subway"]  # its classes, without the last

MINUTES = [0, 1, 2, 3, 5, 8, 10, 15, 20, 30, 45, 60]
ENOUGH = 50_000
ON_TIME = (0 - LOW) // STEP + 1
GUESS = {"long": (0.65, 12), "fast": (0.35, 5), "suburban": (0.35, 5), "regional": (0.35, 5)}


def load(paths):
    """Per kind: how many arrivals and departures of vehicles that hadn't started fall into each step of lateness."""
    out = {(k, a): [0] * BINS for k in range(len(KINDS)) for a in (0, 1)}
    for path in paths.split(","):
        with open(path) as file:
            for n, line in enumerate(file):
                if n < HEAD:
                    continue
                at, count = map(int, line.split())
                cell, bin = divmod(at, BINS)
                kind, state, arrival = cell // (STATES * AHEADS * 2), cell // (AHEADS * 2) % STATES, cell % 2
                if state == 0 and kind < len(KINDS):
                    out[kind, arrival][bin] += count
    return out


def fails(arriving, leaving, minutes):
    later = [0] * (BINS + 1)
    for i in reversed(range(BINS)):
        later[i] = later[i + 1] + arriving[i]
    slack = minutes * 60 // STEP
    # (who is early waits for the time of departure)
    missed = sum(n * later[min(max(i, ON_TIME) + slack + 1, BINS)] for i, n in enumerate(leaving))
    return missed / later[0] / sum(leaving)


def table(paths):
    counts = load(paths)
    kinds = [k for k in range(len(KINDS)) if sum(counts[k, 0]) >= ENOUGH and sum(counts[k, 1]) >= ENOUGH]
    return {KINDS[a]: {KINDS[b]: [round(100 * fails(counts[a, 1], counts[b, 0], m), 1) for m in MINUTES] for b in kinds} for a in kinds}


def between(curve, minutes):
    """What ../src/changes.ts makes of a row of the table."""
    i = bisect_left(MINUTES, minutes)
    if i == len(MINUTES) or MINUTES[i] == minutes:
        return curve[min(i, len(MINUTES) - 1)]
    share = (minutes - MINUTES[i - 1]) / (MINUTES[i] - MINUTES[i - 1])
    return curve[i - 1] + (curve[i] - curve[i - 1]) * share


KIND_OF = {"ICE IC EC TGV RJ RJX NJ EN ICD ECE FLX IRE D ES WB TLK EIC THA EST NZ": 0, "IR RE PE MEX FEX": 1, "S SN": 2}  # as in src/world.rs
TRAINS = {name: kind for names, kind in KIND_OF.items() for name in names.split()}
OTHERS = {"Tram": 4, "Bus": 5, "Metro": 6, "Stadtbahn": 6}


def pairs(path, change, dice, stations=1.0):
    """(arriving kind, onward kind, minutes to spare, missed) of vehicles of one day that ran, at a part of the stations."""
    arrive, leave = defaultdict(list), defaultdict(list)
    kind, trip, line = None, -1, ""
    chosen = {}
    with subprocess.Popen(["zstd", "-dcq", path], stdout=subprocess.PIPE, text=True) as p:
        for text in p.stdout:
            f = text.rstrip("\n").split("\t")
            if f[0] == "T":
                trip, line = trip + 1, f"{f[4]} {f[5]}"
                kind = TRAINS.get(f[4], 3) if f[3] == "Zug" else OTHERS.get(f[3])
                kind = None if "x" in f[7] else kind
            elif f[0] != "S" and kind is not None and not set("pca") & set(f[7]):
                stop = f[0]
                if not chosen.setdefault(stop, dice.random() < stations):
                    continue
                if "A" not in f[7] and f[1] != "-" and f[2] != "-" and f[3] != "N":
                    arrive[stop].append((int(f[1]), int(f[2]), kind, trip, line))
                if "D" not in f[7] and f[4] != "-" and f[5] != "-" and f[6] != "N":
                    leave[stop].append((int(f[4]), max(int(f[5]), -60), kind, trip, line))
    for stop, onward in leave.items():
        came = sorted(arrive[stop])
        times = [a[0] for a in came]
        for at, late, kind, trip, line in onward:
            near = range(bisect_left(times, at - change - 15), bisect_right(times, at - change))
            # (two of those one may have come with; nobody changes to the train back)
            for i in dice.sample(near, min(2, len(near))):
                then, late_before, before, other, its_line = came[i]
                if other != trip and its_line != line:
                    spare = at - change - then
                    yield before, kind, spare, late_before - late > spare * 60


args = [a.split("=", 1) for a in sys.argv[1:] if "=" in a]
if "--compare" in sys.argv:
    (country, before), (_, after) = args
    a, b = table(before), table(after)
    wrong = {"table": [], "guess": []}
    for kind in a:
        some, fade = GUESS.get(kind, (0.3, 4))
        for onto in sorted(set(a[kind]) & set(b.get(kind, {}))):
            for i, m in enumerate(MINUTES[2:8], 2):
                wrong["table"].append(abs(a[kind][onto][i] - b[kind][onto][i]))
                wrong["guess"].append(abs(100 * some * math.exp(-m / fade) - b[kind][onto][i]))
        print(f"{country} {kind:9} onto {'regional'}, 5 and 10 minutes: table {a[kind]['regional'][4]:4} {a[kind]['regional'][6]:4}, "
              f"days after {b[kind]['regional'][4]:4} {b[kind]['regional'][6]:4}, guess {100 * some * math.exp(-5 / fade):4.1f} {100 * some * math.exp(-10 / fade):4.1f}")
    print(f"{country}: points wrong on average with 2 to 15 minutes to spare: " + ", ".join(f"{k} {sum(v) / len(v):.1f} (at most {max(v):.1f})" for k, v in wrong.items()))
elif "--pairs" in sys.argv:
    country, learned = args[0]
    said_by = table(learned)
    dice = random.Random(1)
    met = defaultdict(lambda: [0, 0])
    for path in [a for a in sys.argv[1:] if "=" not in a and not a.startswith("--")]:
        for before, kind, spare, missed in pairs(path, 4 if country == "de" else 2, dice, 1.0 if country == "de" else 0.25):
            cell = met[before, kind, spare]
            cell[0] += 1
            cell[1] += missed
    foreseen = {(a, b): None if (row := said_by.get(KINDS[a], {}).get(KINDS[b])) is None else [between(row, m) for m in range(16)] for a, b, _ in met}

    def report(title, cells):
        cells = [(c, foreseen[c[:2]]) for c in cells if foreseen[c[:2]]]
        n = sum(met[c][0] for c, _ in cells)
        if n >= 2000:
            said, was = sum(met[c][0] * f[c[2]] for c, f in cells) / n, 100 * sum(met[c][1] for c, _ in cells) / n
            print(f"{country} {title:34} {n:8} pairs: said {said:5.1f} %, was {was:5.1f} %")

    for low, high in ((0, 1), (2, 4), (5, 7), (8, 10), (11, 15), (2, 15)):
        report(f"all, {low} to {high} minutes to spare", [c for c in met if low <= c[2] <= high])
    for a, b in sorted({c[:2] for c in met}):
        for low, high in ((3, 7), (8, 12)):
            report(f"{KINDS[a]} onto {KINDS[b]}, {low} to {high}", [c for c in met if c[:2] == (a, b) and low <= c[2] <= high])
    big = [(abs(100 * m / n - foreseen[c[:2]][c[2]]), n) for c, (n, m) in met.items() if n >= 1000 and foreseen[c[:2]] and 2 <= c[2] <= 15]
    if big:
        print(f"{country}: points wrong on average with 2 to 15 minutes to spare, each pair of kinds and minute: {sum(x for x, _ in big) / len(big):.1f} (at most {max(big)[0]:.1f}), {len(big)} of them")
else:
    print(json.dumps({"minutes": MINUTES, "percent": {c: table(paths) for c, paths in args}}))
