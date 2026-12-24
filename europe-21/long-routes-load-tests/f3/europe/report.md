### Requests in: de nl be lu at ch li fr mc gb ie es pt ad it mt dk se no fi is ee lv lt pl cz sk hu si hr ba rs me mk al gr bg ro md cy

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 97 / 321 / 2,286 (41) | 44 / 96 / 210 (41) | 89 / 368 / 599 (257) |
| car 150-600 km | 298 / 736 / 736 (17) | 40 / 311 / 311 (17) | 193 / 715 / 1,862 (146) |
| car 30-150 km | 79 / 297 / 702 (22) | 37 / 64 / 128 (22) | 77 / 291 / 765 (107) |
| car 600-1400 km | 992 / 5,445 / 5,445 (17) | 509 / 1,465 / 1,465 (17) | 738 / 2,490 / 3,000 (113) |
| car < 30 km | 58 / 605 / 3,842 (53) | 24 / 264 / 1,164 (53) | 39 / 238 / 615 (362) |
| departures | 7.6 / 177 / 270 (40) | 13 / 51 / 78 (40) | 4.3 / 16 / 61 (65) |
| isochrone | 19 / 273 / 273 (4) | 15 / 145 / 145 (4) | 65 / 386 / 762 (20) |
| lanes | 20 / 82 / 316 (59) | 11 / 17 / 25 (59) | 12 / 75 / 207 (316) |
| map tile | 2.9 / 6.9 / 17 (200) | 2.5 / 6.6 / 15 (200) | 1.2 / 13 / 118 (10050) |
| matrix | 34 / 163 / 163 (2) | 21 / 133 / 133 (2) | 141 / 550 / 568 (24) |
| plan 30-300 km | 93 / 906 / 906 (17) | 71 / 302 / 302 (17) | 104 / 396 / 444 (21) |
| plan 300-900 km | 344 / 4,136 / 4,136 (7) | 104 / 2,990 / 2,990 (7) | 68 / 934 / 934 (8) |
| plan in a city | 87 / 371 / 437 (36) | 67 / 158 / 161 (36) | 58 / 221 / 393 (49) |
| reverse | 1.0 / 2.1 / 2.1 (6) | 1.0 / 3.8 / 3.8 (6) | 1.3 / 2.2 / 70 (61) |
| speed limits | 12 / 47 / 57 (52) | 4.4 / 8.5 / 18 (52) | 5.9 / 45 / 128 (315) |
| traffic match | 21 / 160 / 195 (100) | 9.0 / 34 / 43 (100) | 5.9 / 55 / 182 (5344, **1 failed**) |
| typing round | 18 / 299 / 779 (194) | 7.6 / 22 / 52 (194) | 19 / 231 / 490 (2313) |
| walk | 23 / 87 / 89 (33) | 15 / 52 / 65 (33) | 20 / 62 / 137 (200) |
| seconds | 53 | 18 | 1,200 |
| failed | 0 | 0 | traffic match: HTTP 400 ×1 |
| plans without a connection | 45 | 45 | 58 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 684 / 6,212; 6,166, 0 again; 36,743; 26 s; 0; 0 | 861 / 6,212; 0, 0 again; 0; 21 s; 0; 0 | 1,168 / 9,442; 12,942, 5,547 again; 68,859; 174 s; 5,478; 0 |
| motis | 208 / 628; 578, 0 again; 4,335; 4 s; 0; 0 | 213 / 628; 0, 0 again; 0; 4 s; 0; 0 | 214 / 725; 97, 0 again; 886; 4 s; 0; 0 |
| geocoder | 16 / 221; 209, 0 again; 59,390; 3 s; 0; 0 | 23 / 221; 0, 0 again; 0; 2 s; 0; 0 | 185 / 571; 1,820, 651 again; 547,498; 36 s; 0; 0 |
| transit | 126 / 29; 0, 0 again; 3; 4 s; 0; 0 | 141 / 29; 0, 0 again; 0; 3 s; 0; 0 | 113 / 26; 0, 0 again; 0; 5 s; 0; 0 |
| traffic | 72 / 523; 0, 0 again; 0; 0 s; 0; 0 | 62 / 523; 0, 0 again; 0; 0 s; 0; 0 | 77 / 284; 0, 0 again; 0; 1 s; 0; 0 |
| places | 38 / 21; 0, 0 again; 0; 0 s; 0; 0 | 38 / 21; 0, 0 again; 0; 0 s; 0; 0 | 40 / 19; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 27 / 69; 26, 0 again; 1; 1 s; 0; 0 | 25 / 69; 0, 0 again; 0; 1 s; 0; 0 | 30 / 96; 1,210, 137 again; 4; 17 s; 4,948; 0 |
| machine: least memory available, MB | 12,154 | 11,730 | 11,476 |
| all waiting for memory / for the disk, % of the time | 0.0 / 36.0 | 0.0 / 0.0 | 0.4 / 8.9 |
| cores busy (of them the load generator) | 0.8 (0.1) | 1.8 (0.1) | 0.7 (0.0) |

