"""How late vehicles are, from the counts of `transit-replay learn`: the curves of apps/transit/src/strategy/delays.ts.

    python3 delay_curves.py ch=<model>[,<model>…] de=<model>[,…] > ../src/strategy/delay-curves.json

Per country, kind of vehicle, how late it is now (`late`, first: not started yet), minutes from there to the event (`ahead`) and
whether it leaves or arrives: the chance in thousandths that it is at least so many `minutes` later than now, with the ones at the
front and zeros at the end left out (`from`: how many ones). As `Model::learned` in src/model.rs has them, on fewer points.
"""
import json
import sys

HEAD, CLASSES, STATES, AHEADS, BINS, LOW, STEP = 56, 8, 16, 8, 202, -1200, 30  # as in src/model.rs
KINDS = ["long", "fast", "suburban", "regional", "tram", "bus", "subway"]  # its classes, without the last
LATE = [-30, 30, 90, 180, 300, 480, 900, 1800]
AHEAD = [90, 210, 420, 780, 1500, 2700, 5400]
MINUTES = [-10, -5, -3, -2, -1, -0.5, 0, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 45, 60, 75]
ENOUGH = 50_000
PER_CLASS = STATES * AHEADS * 2 * BINS


def load(paths):
    counts, runs = [0] * (CLASSES * PER_CLASS), [[0, 0] for _ in range(CLASSES)]
    for path in paths.split(","):
        with open(path) as file:
            for n, line in enumerate(file):
                a, b = map(int, line.split())
                if n < CLASSES:
                    runs[n][0] += a
                    runs[n][1] += b
                elif n >= HEAD:
                    counts[a] += b
    return counts, runs


def curves(paths):
    counts, runs = load(paths)
    general = [sum(counts[k * PER_CLASS + i] for k in range(CLASSES)) for i in range(PER_CLASS)]
    out = {}
    for k, kind in enumerate(KINDS):
        own = counts[k * PER_CLASS:(k + 1) * PER_CLASS]
        if sum(own[: AHEADS * 2 * BINS]) < ENOUGH:
            continue
        cells = []
        for cell in range((len(LATE) + 2) * AHEADS * 2):
            at = cell * BINS
            of_all, mine = general[at:at + BINS], own[at:at + BINS]
            # (a thin cell leans on the same state of all kinds together)
            total = sum(of_all)
            p = [m + (100 * g / total if total else 0) for m, g in zip(mine, of_all)]
            if not sum(p):
                p[(0 - LOW) // STEP + 1] = 1
            tail, left = [], sum(p)
            for x in p:
                tail.append(left)
                left -= x
            row = []
            for m in MINUTES:
                x = (m * 60 - LOW) / STEP + 1
                b = int(x)
                here, after = tail[min(b, BINS - 1)], tail[b + 1] if b + 1 < BINS else 0
                row.append(round(1000 * (here + (after - here) * (x - b)) / sum(p)))
            ones = next(i for i, v in enumerate(row + [0]) if v < 1000)
            while row and row[-1] == 0:
                row.pop()
            cells.append([ones, *row[ones:]])
        ran, gone = runs[k]
        out[kind] = {"runs": round(ran / (ran + gone), 4), "curves": cells}
    return out


print(json.dumps({"minutes": MINUTES, "late": LATE, "ahead": AHEAD, "countries": {c: curves(p) for c, p in (a.split("=", 1) for a in sys.argv[1:])}}, separators=(",", ":")))
