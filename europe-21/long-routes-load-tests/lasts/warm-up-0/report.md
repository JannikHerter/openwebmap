### Requests in: de nl be lu at ch li fr mc gb ie es pt ad it mt dk se no fi is ee lv lt pl cz sk hu si hr ba rs me mk al gr bg ro md cy

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 112 / 273 / 1,009 (41) | 46 / 132 / 217 (41) | 126 / 447 / 3,703 (257) |
| car 150-600 km | 272 / 608 / 608 (17) | 45 / 533 / 533 (17) | 259 / 1,188 / 6,653 (146) |
| car 30-150 km | 111 / 256 / 926 (22) | 45 / 74 / 215 (22) | 125 / 766 / 3,809 (107) |
| car 600-1400 km | 1,053 / 6,389 / 6,389 (17) | 550 / 1,617 / 1,617 (17) | 1,092 / 9,958 / 39,047 (113, **1 failed**) |
| car < 30 km | 66 / 3,513 / 6,385 (53) | 29 / 1,017 / 1,212 (53) | 60 / 275 / 3,416 (362) |
| departures | 11 / 73 / 160 (40) | 14 / 86 / 100 (40) | 4.7 / 14 / 19 (65) |
| isochrone | 23 / 261 / 261 (4) | 17 / 154 / 154 (4) | 57 / 415 / 837 (20) |
| lanes | 25 / 62 / 149 (59) | 13 / 22 / 56 (59) | 15 / 46 / 3,226 (316) |
| map tile | 2.1 / 7.5 / 28 (200) | 2.5 / 9.0 / 19 (200) | 1.3 / 2.4 / 4.5 (10050) |
| matrix | 42 / 221 / 221 (2) | 25 / 166 / 166 (2) | 203 / 586 / 1,347 (24) |
| plan 30-300 km | 120 / 589 / 589 (17) | 88 / 362 / 362 (17) | 122 / 398 / 401 (21) |
| plan 300-900 km | 123 / 3,960 / 3,960 (7) | 94 / 3,369 / 3,369 (7) | 62 / 826 / 826 (8) |
| plan in a city | 116 / 233 / 262 (36) | 91 / 233 / 237 (36) | 70 / 185 / 311 (49) |
| reverse | 0.9 / 6.1 / 6.1 (6) | 1.5 / 3.1 / 3.1 (6) | 1.3 / 2.2 / 2.5 (61) |
| speed limits | 14 / 45 / 90 (52) | 4.9 / 9.7 / 27 (52) | 7.9 / 26 / 290 (315) |
| traffic match | 33 / 100 / 140 (100) | 11 / 46 / 68 (100) | 8.1 / 23 / 683 (5344, **1 failed**) |
| typing round | 14 / 106 / 336 (194) | 9.7 / 29 / 72 (194) | 11 / 65 / 163 (2313) |
| walk | 26 / 70 / 96 (33) | 18 / 67 / 74 (33) | 25 / 69 / 99 (200) |
| seconds | 62 | 22 | 1,200 |
| failed | 0 | 0 | traffic match: HTTP 400 ×1; car 600-1400 km: timeout ×1 |
| plans without a connection | 45 | 45 | 58 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 685 / 7,093; 3,120, 0 again; 239,804; 41 s; 0; 0 | 890 / 7,093; 0, 0 again; 0; 25 s; 0; 0 | 1,215 / 8,306; 16,694, 29,979 again; 2,463,956; 352 s; 21,374; 0 |
| motis | 196 / 628; 578, 0 again; 4,338; 5 s; 0; 0 | 200 / 628; 0, 0 again; 0; 4 s; 0; 0 | 206 / 725; 97, 0 again; 887; 4 s; 0; 0 |
| geocoder | 20 / 224; 209, 0 again; 55,395; 3 s; 0; 0 | 20 / 224; 0, 0 again; 0; 2 s; 0; 0 | 170 / 848; 1,523, 354 again; 427,963; 44 s; 0; 0 |
| transit | 136 / 22; 0, 0 again; 4; 4 s; 0; 0 | 148 / 22; 0, 0 again; 0; 4 s; 0; 0 | 145 / 20; 0, 0 again; 1; 6 s; 0; 0 |
| traffic | 81 / 758; 0, 0 again; 0; 0 s; 0; 0 | 61 / 758; 0, 0 again; 0; 0 s; 0; 0 | 65 / 444; 0, 0 again; 0; 1 s; 0; 0 |
| places | 55 / 7; 0, 0 again; 0; 0 s; 0; 0 | 35 / 7; 0, 0 again; 0; 0 s; 0; 0 | 37 / 7; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 25 / 68; 26, 0 again; 0; 1 s; 0; 0 | 27 / 68; 0, 0 again; 0; 1 s; 0; 0 | 29 / 97; 1,210, 182 again; 4; 18 s; 5,711; 0 |
| machine: least memory available, MB | 12,312 | 11,774 | 11,389 |
| all waiting for memory / for the disk, % of the time | 0.0 / 17.5 | 0.0 / 0.0 | 0.4 / 5.7 |
| cores busy (of them the load generator) | 1.3 (0.1) | 2.0 (0.1) | 0.8 (0.1) |

