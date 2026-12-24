### Requests in: de nl be lu at ch li fr mc gb ie es pt ad it mt dk se no fi is ee lv lt pl cz sk hu si hr ba rs me mk al gr bg ro md cy

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 147 / 311 / 1,031 (41) | 48 / 132 / 261 (41) | 147 / 444 / 3,535 (257) |
| car 150-600 km | 194 / 451 / 451 (17) | 55 / 532 / 532 (17) | 320 / 1,344 / 4,347 (146) |
| car 30-150 km | 99 / 280 / 570 (22) | 43 / 107 / 171 (22) | 171 / 1,081 / 2,704 (107) |
| car 600-1400 km | 920 / 3,608 / 3,608 (17) | 635 / 1,947 / 1,947 (17) | 1,368 / 12,260 / 19,758 (113) |
| car < 30 km | 65 / 460 / 1,571 (53) | 28 / 297 / 1,427 (53) | 75 / 341 / 1,590 (362) |
| departures | 13 / 93 / 102 (40) | 17 / 63 / 83 (40) | 4.9 / 22 / 29 (65) |
| isochrone | 20 / 343 / 343 (4) | 18 / 187 / 187 (4) | 53 / 474 / 1,057 (20) |
| lanes | 31 / 63 / 118 (59) | 14 / 44 / 57 (59) | 16 / 54 / 949 (316) |
| map tile | 2.9 / 7.9 / 22 (200) | 3.3 / 8.0 / 26 (200) | 1.4 / 2.9 / 5.9 (10050) |
| matrix | 43 / 202 / 202 (2) | 26 / 175 / 175 (2) | 200 / 711 / 1,402 (24) |
| plan 30-300 km | 123 / 716 / 716 (17) | 101 / 420 / 420 (17) | 137 / 393 / 431 (21) |
| plan 300-900 km | 138 / 4,145 / 4,145 (7) | 125 / 4,209 / 4,209 (7) | 66 / 678 / 678 (8) |
| plan in a city | 114 / 237 / 246 (36) | 97 / 265 / 295 (36) | 78 / 263 / 331 (49) |
| reverse | 1.0 / 5.6 / 5.6 (6) | 1.7 / 4.2 / 4.2 (6) | 1.2 / 2.5 / 4.8 (61) |
| speed limits | 17 / 51 / 63 (52) | 5.6 / 12 / 26 (52) | 8.2 / 28 / 45 (315) |
| traffic match | 34 / 115 / 153 (100) | 13 / 43 / 57 (100) | 8.3 / 24 / 48 (5344, **1 failed**) |
| typing round | 17 / 132 / 492 (194) | 12 / 33 / 84 (194) | 11 / 77 / 150 (2313) |
| walk | 30 / 99 / 105 (33) | 20 / 81 / 85 (33) | 25 / 82 / 116 (200) |
| seconds | 42 | 24 | 1,200 |
| failed | 0 | 0 | traffic match: HTTP 400 ×1 |
| plans without a connection | 45 | 45 | 58 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 739 / 7,999; 1,938, 0 again; 59,820; 31 s; 0; 0 | 902 / 7,999; 0, 0 again; 0; 26 s; 0; 0 | 1,225 / 8,404; 12,328, 10,487 again; 2,214,109; 278 s; 10,102; 0 |
| motis | 198 / 628; 578, 0 again; 4,334; 5 s; 0; 0 | 197 / 628; 0, 0 again; 0; 5 s; 0; 0 | 207 / 725; 97, 0 again; 886; 4 s; 0; 0 |
| geocoder | 20 / 221; 209, 0 again; 57,009; 4 s; 0; 0 | 20 / 221; 0, 0 again; 0; 2 s; 0; 0 | 185 / 1,057; 1,352, 183 again; 400,795; 46 s; 781; 0 |
| transit | 125 / 53; 0, 0 again; 4; 4 s; 0; 0 | 128 / 53; 0, 0 again; 0; 4 s; 0; 0 | 133 / 50; 0, 0 again; 0; 7 s; 0; 0 |
| traffic | 73 / 464; 0, 0 again; 0; 0 s; 0; 0 | 62 / 464; 0, 0 again; 0; 0 s; 0; 0 | 77 / 419; 0, 0 again; 0; 2 s; 0; 0 |
| places | 52 / 3; 0, 0 again; 0; 0 s; 0; 0 | 36 / 3; 0, 0 again; 0; 0 s; 0; 0 | 38 / 3; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 26 / 68; 27, 0 again; 2; 1 s; 0; 0 | 26 / 68; 0, 0 again; 0; 1 s; 0; 0 | 31 / 97; 1,236, 196 again; 3; 21 s; 6,329; 0 |
| machine: least memory available, MB | 12,076 | 11,852 | 11,294 |
| all waiting for memory / for the disk, % of the time | 0.0 / 13.1 | 0.0 / 0.0 | 0.4 / 7.6 |
| cores busy (of them the load generator) | 1.6 (0.1) | 2.4 (0.1) | 0.9 (0.1) |

