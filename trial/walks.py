"""walks.py south|short LIST OUT: a shorter list of walks for the comparison, as many usable ones in both.
south: the first 395,970 lines, as the list of 29 December had been filled from south to north.
short: every pair that is too far or without a way (they add nothing to a timetable), and the shortest walks from all of Europe."""
import sys
kind, src, out = sys.argv[1:4]; N = 395970; L = [l for l in open(src) if l.strip()]
usable = lambda l: 0 < int(l.split()[4]) <= 420
south = L[:N]
if kind == "south": keep = south
else:
    keep = sorted([l for l in L if usable(l)], key=lambda l: int(l.split()[4]))[:sum(map(usable, south))]
    keep = sorted(keep + [l for l in L if not usable(l)], key=lambda l: tuple(map(int, l.split()[:4])))
open(out, "w").writelines(keep); print(f"{kind}: {len(keep)} pairs, {sum(map(usable, keep))} usable")
