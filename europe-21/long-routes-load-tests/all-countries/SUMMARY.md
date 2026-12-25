Europe 21, the night's load test (run 51687047793, first try, 25 Dec 0:56 to 2:11): the 48 countries with ALL of groups 2 and 3, Great Britain included (Europe 32's set-all2; tt.bin 5.4 GB, folder 10.4 GB). Hashes of the downloaded file match the release. Measured on one runner, both splits one after another.

RECOMMENDATION: stay with Valhalla 9 GB / MOTIS 2.5 GB, also with all these countries. Both splits held: no OOM kill, no failed connection search. 3 GB for MOTIS brought no clear gain in speed, and Valhalla read more again.

| | 9 / 2.5 | 8.5 / 3 |
|---|---|---|
| Usual load, 20 min: cars 600-1,400 km, median / p95 / p99 (72) | 0.67 / 1.62 / 1.76 s | 0.72 / 1.33 / 1.88 s |
| Connections in a city, median / p95 (50) | 0.37 / 0.92 s | 0.37 / 0.83 s |
| Connections 30-300 km (20) | 0.86 / 1.62 s | 0.83 / 1.66 s |
| Valhalla read again | 3.6 GB | 4.7 GB |
| MOTIS read again | 0 | 0 |
| 30 times the connection searches, 4 min: in a city, median / p95 (230) | 0.40 / 1.93 s | 0.40 / 2.01 s |
| 30-300 km (138) | 0.96 / 3.70 s | 1.02 / 3.50 s |
| 300-900 km (30) | 1.53 / 5.07 s | 1.64 / 6.95 s |
| slowest connection search | 15.5 s | 15.3 s |
| cars 600-1,400 km meanwhile, p95 / p99 (23) | 1.93 / 3.32 s | 1.97 / 3.46 s |
| MOTIS read again in those 4 min | 0.9 GB | 0.2 GB |

The limits for long car trips (p95 < 2.5 s, p99 < 4 s) are met in every phase. This runner was slower than the last one (EPYC 7763, disk 78 MB/s in small reads), so don't compare these times with yesterday's table.

What it doesn't show:
- 2.5 GB is no longer roomy: under many searches MOTIS sits at its limit and re-reads. That was only 4 minutes on a disk about twice as fast as the server's. If the server gets many connection searches for hours, look at MOTIS' re-reads there first.
- No live data (realtime feeds) in MOTIS here. They need some extra memory that isn't in these numbers.
- One connection search of 300-900 km takes about 15 s under this load, with both splits. The apps give up after 15 s, and the server is slower. More memory for MOTIS didn't change it (15.5 and 15.3 s).
- An answer can also lack its extra search: the transit service gave up on one (longer walks, or no walks between stops) 3 times at 9 / 2.5 and 2 times at 8.5 / 3 in the busy phase, and once per split right after the start. The search itself was still answered.
- 158 of the 398 connection searches in the busy phase found no public transport, the same number with both splits, so the memory isn't the cause. I can't explain all of them. By rough boxes on the map, 41 touch a country without a timetable and 56 touch Paris, Lyon or Toulouse, where local timetables are missing. 117 are shorter than 3 km, where walking may simply be better (not checked). These groups can overlap. The earlier runs had many too (26 of 78 at usual load, 22 of 78 now). So this test says how fast the answers are, not how good they are.
- Only about 9 % of the searches start in the nine new countries.
- Disk on the server: the timetable folder grows from about 4.4 to 10.4 GB, and a swap needs both for a while.

The only failed request was Lyon to Nantes again, once per split: the park that is closed at night. The second check follows at 08:10.
