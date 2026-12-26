# PR 997 (best route and alternatives on two threads at once) under load, 26 December 2026

Run 51869980263: two GitHub runners (4 cores, 16 GB), on each four turns with the same requests, main (863524e40) and #997
(846ee5d6f) in the order main, new, new, main and the reverse on the other. Graph and search index `data-europe49-20261225`,
timetables `set-four`, Valhalla 9g with 6 threads, MOTIS 2560m. No memory kill, no restart; the only error (a start in Lyon without
a way out) is the same with both.

- `all.txt`: all eight turns together (`all.py <folder of the two artifacts>`), with a 90 % range for the ratio of the 95 % values
- `runner-*/threads.md`: each runner, with cores, memory, threads and waiting for a core per turn

The second thread runs for car routes with alternatives that are searched from both ends and under 1,000 km: from 500 km on, and
shorter ones only without a departure time. The apps send one for cars, so their short routes don't start it. 627 of the test's 2,190
route requests do, far more than in use.

| 95 %, ms, main → #997 | normal | very busy (4×) | 3 long routes at all times |
|---|---|---|---|
| typing | 72 → 76 | 118 → 121 | 125 → 122 |
| trips | 908 → 952 | 2,831 → 3,348 | 1,725 → 1,958 |
| car < 30 km, now | 91 → 93 | 476 → 685 | 237 → 509 |
| car 500-1,000 km | 1,023 → 782 | 3,018 → 2,875 | 2,392 → 2,384 |

Most own memory of Valhalla: 1,654 MB with main, 1,863 MB with #997. Not tested: a limit for how many second threads run at once.

To repeat: branch `t3/europe-serve-timetables`, change `.github/trial/threads.run`, push (`serve-threads.yml`, about 90 min).
10 times the usual load is more than 4 cores can do with either (run 51865592038).
