# PR 997 (best route and alternatives on two threads at once) under load, 26 December 2026

Run 51869980263: two GitHub runners (4 cores, 16 GB), on each four turns with the same requests, main (863524e40) and #997
(846ee5d6f) in the order main, new, new, main and the reverse on the other. Graph and search index `data-europe49-20261225`,
timetables `set-four`, Valhalla 9g with 6 threads, MOTIS 2560m. No memory kill, no restart; the only error (a start in Lyon without
a way out) is the same with both.

- `all.txt`: all eight turns together (`all.py <folder of the two artifacts> [<variant> [<set>]]`), with a 90 % range for the ratio of the 95 % values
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

Most own memory of Valhalla: 1,654 MB with main, 1,863 MB with #997. The limit came after this, see below.

To repeat: branch `t3/europe-serve-timetables`, change `.github/trial/threads.run`, push (`serve-threads.yml`, about 90 min).
10 times the usual load is more than 4 cores can do with either (run 51865592038).

## With a limit of second threads (591a42517, `thor.second_searches`), `limit/`

Run 51885087743, twelve turns: main, limit 2, limit 1. 95 %, ms, main / 2 / 1. The limit helps where the cores are full, at 4 times the load the
threads rarely overlap and it seldom acts. No clear difference between 2 and 1.

| | normal | very busy (4x) | 3 long routes at all times |
|---|---|---|---|
| typing | 65 / 73 / 71 | 100 / 109 / 115 | 112 / 116 / 113 |
| trips | 853 / 899 / 920 | 2,381 / 2,993 / 2,962 | 1,675 / 1,708 / 1,817 |
| car < 30 km, now | 91 / 89 / 81 | 397 / 544 / 504 | 261 / 308 / 300 |
| car 500-1,000 km | 975 / 738 / 880 | 2,781 / 2,773 / 3,097 | 2,284 / 2,438 / 2,333 |

## Without second threads, and with the usual mix, `without/`

Run 51899433510, twelve turns at 4 times the load: main, `second_searches` 0, 2. `threads` is the request set of the other runs (627 of 2,190 route
requests start the thread), `usual` the usual mix (70 of 1,890; its share of long routes is assumed, not counted in production). 95 %, ms, main / 0 / 2.

| | usual | threads |
|---|---|---|
| typing | 122 / 128 / 129 | 166 / 169 / 168 |
| trips | 1,698 / 1,699 / 1,617 | 3,009 / 2,863 / 3,777 |
| car < 30 km, now | 337 / 312 / 305 | 1,151 / 929 / 1,427 |
| car 500-1,000 km | 2,615 / 2,673 / 2,567 | 3,475 / 3,538 / 3,904 |
| car 500-1,000 km, middle | 706 / 703 / 587 | 914 / 889 / 838 |

So the second thread is what slows the others down, not the rest of #997, and only with far more such routes than usual. Verdict: merge with limit 2.
