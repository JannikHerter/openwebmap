# Load tests of long routes, 2026-12-23 and 24 (thread "Europe 21")
Reports of the runs on GitHub's runners (report.md, start.txt, one JSON line per step; `python3 lat.py <file>.jsonl` prints them).
- p1-p3: the 48 plain, before #861 (even spread; mix; more load). fin: half packed. f1-f4: with #861 at 10.5 GB (run 51613622688;
  f1 even spread, f2 mix, f3 more load, f4 with the warm-up of #883). l1, l2: as live, #861 + #843 at 9.5 GB (run 51632209689).
- lasts: does a warm-up last (before #861). btw: #843 against main.
- trial-branches.bundle: the deleted trial branches (`git fetch trial-branches.bundle '<branch>:<branch>'` in the repo).
../read-ahead: the lab for cold reads and #861.
- less: run 51664387013 (24 December, 22:27 to 00:22), three splits of the memory one after another on one machine, warm-up on, timetables
  with coaches and eight more countries: v85-m30 (Valhalla 8.5 GB, MOTIS 3 GB, also 5x), v90-m25, v95-m20. less/branch: what the
  deleted branch t3/europe-less-for-valhalla changed against main.
- To repeat "less" with other timetables: branch t3/europe-serve-timetables. In a checkout of it
  `cp .github/trial/serve.env.example .github/trial/serve.run`, set TIMETABLE (and MOTIS, SPLITS, DAY), commit, push. Its MOTIS image
  (run 51639207058) is kept until 31 December, the requests until 23 January 2027, graph and search come from the release data-europe48-20261224.
- all-countries: run 51687047793 (25 December, night), timetables of groups 2 and 3 with Great Britain, 9 / 2.5 and 8.5 / 3 GB. SUMMARY.md first.
