### Requests in: de nl be lu at ch li fr mc gb ie es pt ad it mt dk se no fi is ee lv lt pl cz sk hu si hr ba rs me mk al gr bg ro md cy

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 94 / 241 / 811 (41) | 38 / 86 / 127 (41) | 90 / 226 / 491 (257) |
| car 150-600 km | 232 / 512 / 512 (17) | 36 / 317 / 317 (17) | 181 / 558 / 1,455 (146) |
| car 30-150 km | 76 / 195 / 606 (22) | 35 / 72 / 164 (22) | 91 / 331 / 513 (107) |
| car 600-1400 km | 730 / 4,373 / 4,373 (17) | 460 / 1,207 / 1,207 (17) | 780 / 4,817 / 7,751 (113) |
| car < 30 km | 54 / 723 / 4,619 (53) | 23 / 232 / 1,159 (53) | 41 / 188 / 878 (362) |
| departures | 8.5 / 73 / 84 (40) | 14 / 41 / 65 (40) | 4.8 / 13 / 15 (65) |
| isochrone | 14 / 208 / 208 (4) | 15 / 137 / 137 (4) | 37 / 273 / 566 (20) |
| lanes | 14 / 31 / 57 (59) | 9.7 / 23 / 34 (59) | 11 / 24 / 37 (316) |
| map tile | 2.2 / 4.7 / 11 (200) | 2.0 / 5.5 / 12 (200) | 1.2 / 2.2 / 2.9 (10050) |
| matrix | 26 / 94 / 94 (2) | 19 / 114 / 114 (2) | 127 / 307 / 536 (24) |
| plan 30-300 km | 65 / 386 / 386 (17) | 66 / 266 / 266 (17) | 77 / 309 / 317 (21) |
| plan 300-900 km | 92 / 3,056 / 3,056 (7) | 84 / 2,761 / 2,761 (7) | 51 / 532 / 532 (8) |
| plan in a city | 60 / 148 / 159 (36) | 64 / 153 / 169 (36) | 50 / 123 / 203 (49) |
| reverse | 0.7 / 5.9 / 5.9 (6) | 1.3 / 4.4 / 4.4 (6) | 1.5 / 2.3 / 2.9 (61) |
| speed limits | 7.2 / 22 / 27 (52) | 4.1 / 7.3 / 20 (52) | 5.6 / 12 / 19 (315) |
| traffic match | 12 / 35 / 71 (100) | 8.4 / 30 / 40 (100) | 5.2 / 13 / 19 (5344, **1 failed**) |
| typing round | 10 / 77 / 252 (194) | 6.7 / 22 / 44 (194) | 7.1 / 41 / 90 (2313) |
| walk | 18 / 44 / 59 (33) | 13 / 42 / 54 (33) | 16 / 47 / 73 (200) |
| seconds | 44 | 17 | 1,200 |
| failed | 0 | 0 | traffic match: HTTP 400 ×1 |
| plans without a connection | 45 | 45 | 58 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 668 / 5,483; 5,436, 0 again; 280,309; 22 s; 0; 0 | 909 / 5,483; 0, 0 again; 0; 19 s; 0; 0 | 1,262 / 8,490; 13,847, 6,895 again; 1,786,480; 163 s; 6,907; 0 |
| motis | 202 / 628; 578, 0 again; 4,329; 4 s; 0; 0 | 204 / 628; 0, 0 again; 0; 4 s; 0; 0 | 191 / 725; 97, 0 again; 886; 3 s; 0; 0 |
| geocoder | 20 / 222; 209, 0 again; 57,090; 2 s; 0; 0 | 26 / 222; 0, 0 again; 0; 1 s; 0; 0 | 176 / 1,065; 1,352, 183 again; 385,605; 31 s; 660; 0 |
| transit | 122 / 29; 0, 0 again; 4; 3 s; 0; 0 | 128 / 29; 0, 0 again; 0; 3 s; 0; 0 | 135 / 27; 0, 0 again; 0; 5 s; 0; 0 |
| traffic | 82 / 569; 0, 0 again; 0; 0 s; 0; 0 | 61 / 569; 0, 0 again; 0; 0 s; 0; 0 | 67 / 491; 0, 0 again; 0; 1 s; 0; 0 |
| places | 52 / 33; 0, 0 again; 0; 0 s; 0; 0 | 36 / 33; 0, 0 again; 0; 0 s; 0; 0 | 40 / 30; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 22 / 68; 26, 0 again; 2; 1 s; 0; 0 | 25 / 68; 0, 0 again; 0; 1 s; 0; 0 | 30 / 94; 1,237, 519 again; 5; 16 s; 6,242; 0 |
| machine: least memory available, MB | 12,016 | 11,434 | 11,147 |
| all waiting for memory / for the disk, % of the time | 0.0 / 24.4 | 0.0 / 0.0 | 0.2 / 4.4 |
| cores busy (of them the load generator) | 0.8 (0.1) | 1.9 (0.1) | 0.5 (0.0) |

