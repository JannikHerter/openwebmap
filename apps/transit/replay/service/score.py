"""What check.ts found, against the rules (../README.md, "Does the finished service keep its word?").

    python3 score.py <rows.tsv…> [odd|even] [seen]        # seen: only the trips on which every time that counts was reported
"""

import csv
import random
import sys
from collections import defaultdict

HALF = [a for a in sys.argv[1:] if a in ("odd", "even", "seen")]
rows = [r for a in sys.argv[1:] if a not in HALF for r in csv.DictReader(open(a), delimiter="\t")]
answered = {(r["day"], r["question"]) for r in rows if r["recommended"] == "1"}
for r in rows:
    # (the apps show no percentage then)
    if r["guessed"] == "1":
        r["sure"] = r["likely"] = r["in_time"] = ""
for half in HALF:
    rows = [r for r in rows if (r["unseen"] == "0" if half == "seen" else int(r["day"][-2:]) % 2 == (half == "odd"))]
there = lambda r: float("inf") if r["there"] == "never" else float(r["there"])  # noqa: E731
days = sorted({r["day"] for r in rows})


def share(rows, what):
    """The share of rows for which `what` is true, and its range when whole days are drawn again."""
    by_day = defaultdict(list)
    for r in rows:
        by_day[r["day"]].append(float(what(r)))
    if not by_day:
        return "none"
    dice, draws = random.Random(1), []
    for _ in range(2000):
        drawn = [x for d in dice.choices(list(by_day), k=len(by_day)) for x in by_day[d]]
        draws.append(sum(drawn) / len(drawn))
    draws.sort()
    all_ = [x for d in by_day.values() for x in d]
    return f"{100 * sum(all_) / len(all_):.1f} % ({100 * draws[50]:.1f} to {100 * draws[1949]:.1f}), {len(all_)}"


leave, arrive = ([r for r in rows if r["by"] == w] for w in ("leave", "arrive"))
print(len(days), "days,", len({(r["day"], r["question"]) for r in rows}), "questions,", len(rows), "connections")
silent = [r for r in arrive if not r["in_time"]]
silent_questions = list({(r["day"], r["question"]): r for r in rows if (r["day"], r["question"]) not in answered}.values())
print(len(silent_questions), "questions have no answer: they count as recommended without a 95 % time")
print(f"{sum(r['recommended'] == '1' and r['guessed'] == '1' for r in rows)} recommended and {sum(r['guessed'] == '1' for r in rows)} of all connections are only guessed at: no percentage")
print(f"{sum(r['recommended'] == '1' for r in silent)} recommended and {len(silent)} of all connections with \"arrive by\" have no chances: left out below")
for name, some in (("recommended", lambda r: r["recommended"] == "1"), ("all", lambda r: True)):
    of = [r for r in leave if some(r)]
    if name == "recommended":
        of += [{**r, "sure": "", "likely": ""} for r in silent_questions if r["by"] == "leave"]
    named = [r for r in of if r["sure"]]
    print(f"\nleave at, {name}")
    print("  a 95 % time is named for    ", share(of, lambda r: bool(r["sure"])))
    print("  there by then               ", share(named, lambda r: there(r) <= float(r["sure"])))
    print("  there by the 50 % time      ", share([r for r in of if r["likely"]], lambda r: there(r) <= float(r["likely"])))
    late = sorted(float(r["sure"]) - float(r["planned"]) for r in named)
    print("  95 % time after the planned  ", f"{late[len(late) // 2]:.0f} min (median), {late[len(late) * 9 // 10]:.0f} (one in ten)")
    for n, m in ((1, 1), (2, 2), (3, 3), (4, 99)):
        some_rides = [r for r in named if n <= int(r["rides"]) <= m]
        print(f"    {n}{'+' if m > n else ''} rides: there by the 95 % time", share(some_rides, lambda r: there(r) <= float(r["sure"])))
    known = [r for r in arrive if some(r) and r["in_time"]]
    print(f"arrive by, {name}")
    print("  95 % sure or more, in time   ", share([r for r in known if float(r["in_time"]) >= 0.95], lambda r: there(r) <= float(r["asked"])))
    if known:
        print(f"  said {100 * sum(float(r['in_time']) for r in known) / len(known):.1f} % on average, was      ", share(known, lambda r: there(r) <= float(r["asked"])))
    for low, high in ((0, 0.3), (0.3, 0.5), (0.5, 0.7), (0.7, 0.85), (0.85, 0.95)):
        part = [r for r in known if low <= float(r["in_time"]) < high]
        if part:
            print(f"    said {100 * low:.0f} to {100 * high:.0f} % ({100 * sum(float(r['in_time']) for r in part) / len(part):.0f} on average):", share(part, lambda r: there(r) <= float(r["asked"])))
