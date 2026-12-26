"""The marks of README.md from the rows of `transit-replay replay`: python score.py <rows.tsv> [first day] [last day]"""
import os
import random
import sys
from collections import defaultdict

TRAVELLERS = "foresight today today_wary naive live buffer2 buffer5 roomy1 roomy2 roomy5 wary wary1 borrowed guess strategy".split()
NEVER = 500_000_000
GIVE_UP = 30 * 3600  # as in src/ride.rs: not there by then
RIVAL = os.environ.get("RIVAL", "guess")  # the best simple rule of the try-out days

rows = []
head = None
for line in open(sys.argv[1]):
    f = line.rstrip("\n").split("\t")
    if f[0] == "day":
        head = f
        TRAVELLERS += [t for t in ("once_guess", "once", "paper", "paper10", "paper30", "asks", "asks30", "asks100", "asks300", "plain100", "net10", "net30", "net_a", "net_b", "early100", "net_early") if t in head and t not in TRAVELLERS]
        continue
    r = dict(zip(head, f))
    if (len(sys.argv) > 2 and r["day"] < sys.argv[2]) or (len(sys.argv) > 3 and r["day"] > sys.argv[3]):
        continue
    # (SEEN=1: only the trips on which `today`, `guess` and `strategy` took nothing whose time nobody reported)
    if os.environ.get("SEEN") and r["unseen"] != "0":
        continue
    rows.append({k: (v if k in ("day", "from", "to") else int(v)) for k, v in r.items()})


def marks(rows):
    out = {}
    for t in TRAVELLERS:
        late = sorted((r[t] - r["timetable"]) / 60 for r in rows)
        n = len(late)
        out[t] = (sum(late) / n, late[n // 2], sum(late[-(n // 10 or 1) :]) / (n // 10 or 1), 100 * sum(x <= 5 for x in late) / n,
                  100 * sum(x > 30 for x in late) / n)
    return out


def report(title, rows):
    if len(rows) < 30:
        return
    days = defaultdict(list)
    for r in rows:
        days[r["day"]].append(r)
    m = marks(rows)
    plan = sum(r["timetable"] - r["start"] for r in rows) / len(rows) / 60
    print(f"\n## {title}: {len(rows)} trips on {len(days)} days, {plan:.1f} minutes by the timetable\n")
    print(f"| | Minutes later than the timetable | Median | Worst tenth | At most 5 min late | More than 30 min late | Minutes won against `{RIVAL}` | On time, points against `{RIVAL}` |")
    print("|---|---|---|---|---|---|---|---|")
    dice = random.Random(1)
    keys = list(days)
    again = defaultdict(list)
    sums = {d: {t: (sum((r[RIVAL] - r[t]) / 60 for r in rs), sum((r[t] - r["timetable"] <= 300) - (r[RIVAL] - r["timetable"] <= 300) for r in rs), len(rs))
                for t in TRAVELLERS} for d, rs in days.items()}
    for _ in range(2000):
        pick = [sums[dice.choice(keys)] for _ in keys]
        for t in TRAVELLERS:
            n = sum(p[t][2] for p in pick)
            again[t].append((sum(p[t][0] for p in pick) / n, 100 * sum(p[t][1] for p in pick) / n))
    for t in TRAVELLERS:
        mean, med, worst, ok, bad = m[t]
        won, pts = (sorted(x[i] for x in again[t]) for i in (0, 1))
        print(f"| {t} | {mean:.2f} | {med:.1f} | {worst:.1f} | {ok:.1f} % | {bad:.1f} % | {m[RIVAL][0] - mean:+.2f} ({won[50]:+.2f} to {won[1949]:+.2f}) | "
              f"{ok - m[RIVAL][3]:+.1f} ({pts[50]:+.1f} to {pts[1949]:+.1f}) |")
    # (a time that can't be named isn't shown: said how often that is, and what the share is if it counts as broken)
    said = {p: [r for r in rows if r["p" + str(p)] < NEVER] for p in (50, 80, 90, 95)}
    there = lambda r, p: r["strategy"] <= r["p" + str(p)] and r["strategy"] != GIVE_UP  # noqa: E731
    sure = [f"{p} %: {100 * sum(there(r, p) for r in rs) / max(1, len(rs)):.1f} % (named for {100 * len(rs) / len(rows):.0f} %, of all trips {100 * sum(there(r, p) for r in rs) / len(rows):.1f} %)"
            for p, rs in said.items()]
    wait = sorted((r["p95"] - r["timetable"]) / 60 for r in rows)
    print(f"\nSaid and true: {', '.join(sure)}. The 95 % time is {wait[len(wait) // 2]:.0f} minutes after the timetable's (median). "
          f"Same as `live`: {100 * sum(abs(r['strategy'] - r['live']) < 60 for r in rows) / len(rows):.0f} % of the trips. "
          f"Rides: live {sum(r['live_rides'] for r in rows) / len(rows):.2f}, strategy {sum(r['strategy_rides'] for r in rows) / len(rows):.2f}.")


report("Two rides or more", [r for r in rows if r["rides"] >= 2])
report("One ride", [r for r in rows if r["rides"] < 2])
