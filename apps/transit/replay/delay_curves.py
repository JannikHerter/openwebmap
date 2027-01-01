"""How late vehicles are, from the counts of `transit-replay learn`: the curves of apps/transit/src/strategy/delays.ts.

    python3 delay_curves.py ch=<model>[,<model>…] de=<model>[,…] > ../src/strategy/delay-curves.json

`trouble` of a kind has the first row (not started yet) again, and `runs`, by what somebody has gone through who changes to it: the last vehicle
came up to 599 seconds late (the limits are `trouble` of all), or later; one didn't run here; then the first two again for somebody who on the way before
had one that was later than the first limit, and for somebody who had one that didn't run (`Learner::trouble`, from <model>.trouble). `again`: the chance that it runs when the last one of its kind
to the same next stop didn't, or the last 2, 3, 4 and more.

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
TROUBLE, ROW = [599], 4  # as there
TROUBLES = 3 * (len(TROUBLE) + 1) + 1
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


def table(own, of_all, n):
    """The curves of `n` cells of one kind."""
    cells = []
    for cell in range(n):
        at = cell * BINS
        general, mine = of_all[at:at + BINS], own[at:at + BINS]
        # (a thin cell leans on the same state of all kinds together)
        total = sum(general)
        p = [m + (100 * g / total if total else 0) for m, g in zip(mine, general)]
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
    return cells


def troubles(paths, kinds):
    """By trouble and kind: {runs, curves}; the last one: the chances that it runs when the last 1, 2, … of its kind to the same stop didn't."""
    size = AHEADS * 2 * BINS
    counts, runs = [0] * (TROUBLES * CLASSES * size), [[0, 0] for _ in range((TROUBLES + ROW) * CLASSES)]
    for path in paths.split(","):
        with open(path + ".trouble") as file:
            for n, line in enumerate(file):
                a, b = map(int, line.split())
                if n < len(runs):
                    runs[n][0] += a
                    runs[n][1] += b
                else:
                    counts[a] += b
    for t in range(TROUBLES):
        of = [counts[(t * CLASSES + k) * size:(t * CLASSES + k + 1) * size] for k in range(CLASSES)]
        general = [sum(x) for x in zip(*of)]
        row = runs[t * CLASSES:(t + 1) * CLASSES]
        every = sum(r[0] for r in row) / max(1, sum(map(sum, row)))
        yield {k: {"runs": round((row[k][0] + 50 * every) / (sum(row[k]) + 50), 4), "curves": table(of[k], general, AHEADS * 2)} for k in kinds}
    rows = [runs[t * CLASSES:(t + 1) * CLASSES] for t in range(TROUBLES, TROUBLES + ROW)]
    # (where there is little to learn from it leans on all kinds together; and never more likely after more of them)
    all_kinds = [sum(r[0] for r in row) / max(1, sum(map(sum, row))) for row in rows]
    of = {k: [(row[k][0] + 50 * every) / (sum(row[k]) + 50) for row, every in zip(rows, all_kinds)] for k in kinds}
    yield {k: [round(min(x[: i + 1]), 4) for i in range(ROW)] for k, x in of.items()}


def curves(paths):
    counts, runs = load(paths)
    general = [sum(counts[k * PER_CLASS + i] for k in range(CLASSES)) for i in range(PER_CLASS)]
    out = {}
    for k, kind in enumerate(KINDS):
        own = counts[k * PER_CLASS:(k + 1) * PER_CLASS]
        if sum(own[: AHEADS * 2 * BINS]) < ENOUGH:
            continue
        cells = table(own, general, (len(LATE) + 2) * AHEADS * 2)
        ran, gone = runs[k]
        out[kind] = {"runs": round(ran / (ran + gone), 4), "curves": cells}
    *after, again = troubles(paths, [KINDS.index(k) for k in out])
    for kind, x in out.items():
        x |= {"again": again[KINDS.index(kind)], "trouble": [t[KINDS.index(kind)] for t in after]}
    return out


print(json.dumps({"minutes": MINUTES, "late": LATE, "ahead": AHEAD, "trouble": TROUBLE, "countries": {c: curves(p) for c, p in (a.split("=", 1) for a in sys.argv[1:])}}, separators=(",", ":")))
