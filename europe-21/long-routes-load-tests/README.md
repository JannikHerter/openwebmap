# Load tests of long routes, 2026-12-23 and 24 (thread "Europe 21")
Reports of the runs on GitHub's runners (report.md, start.txt, one JSON line per step; `python3 lat.py <file>.jsonl` prints them).
- p1-p3: the 48 plain, before #861 (even spread; mix; more load). fin: half packed. f1-f4: with #861 at 10.5 GB (run 51613622688;
  f1 even spread, f2 mix, f3 more load, f4 with the warm-up of #883). l1, l2: as live, #861 + #843 at 9.5 GB (run 51632209689).
- lasts: does a warm-up last (before #861). btw: #843 against main.
- trial-branches.bundle: the deleted trial branches (`git fetch trial-branches.bundle '<branch>:<branch>'` in the repo).
../read-ahead: the lab for cold reads and #861.
