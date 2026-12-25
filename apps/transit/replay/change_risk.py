"""How often a change fails, from the counts of `transit-replay learn`: the table of apps/transit/src/changes.ts.

    python3 change_risk.py ch=<model>[,<model>…] de=<model>[,…] > ../src/change-risk.json
    python3 change_risk.py --compare ch=<learned> ch=<days after it>       # and the guess for places without a table

The chance that the arriving vehicle is so much later than the next one that a change with this many minutes to spare fails, as foreseen
before the two start. As if one's delay said nothing about the other's; that a vehicle waits for the change isn't in the data.
"""
import json
import math
import sys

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
else:
    print(json.dumps({"minutes": MINUTES, "percent": {c: table(paths) for c, paths in args}}))
