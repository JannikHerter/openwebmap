### Requests in: de nl be lu at ch li fr mc gb ie es pt ad it mt dk se no fi is ee lv lt pl cz sk hu si hr ba rs me mk al gr bg ro md cy

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 97 / 277 / 905 (41) | 44 / 134 / 205 (41) | 109 / 272 / 383 (257) |
| car 150-600 km | 135 / 400 / 400 (17) | 63 / 481 / 481 (17) | 248 / 632 / 1,349 (146) |
| car 30-150 km | 59 / 124 / 404 (22) | 50 / 110 / 176 (22) | 114 / 392 / 686 (107) |
| car 600-1400 km | 703 / 4,131 / 4,131 (17) | 590 / 1,450 / 1,450 (17) | 1,140 / 3,739 / 6,677 (113) |
| car < 30 km | 36 / 1,182 / 1,347 (53) | 32 / 1,148 / 1,559 (53) | 54 / 226 / 1,221 (362) |
| departures | 14 / 98 / 164 (40) | 15 / 52 / 83 (40) | 4.6 / 15 / 23 (65) |
| isochrone | 18 / 164 / 164 (4) | 17 / 158 / 158 (4) | 48 / 421 / 849 (20) |
| lanes | 20 / 46 / 49 (59) | 13 / 26 / 53 (59) | 15 / 35 / 45 (316) |
| map tile | 2.4 / 11 / 18 (200) | 2.3 / 8.6 / 26 (200) | 1.3 / 2.5 / 3.9 (10050) |
| matrix | 26 / 139 / 139 (2) | 24 / 154 / 154 (2) | 180 / 526 / 805 (24) |
| plan 30-300 km | 97 / 678 / 678 (17) | 107 / 428 / 428 (17) | 109 / 414 / 494 (21) |
| plan 300-900 km | 118 / 4,167 / 4,167 (7) | 100 / 3,612 / 3,612 (7) | 71 / 598 / 598 (8) |
| plan in a city | 85 / 258 / 425 (36) | 91 / 240 / 249 (36) | 69 / 201 / 336 (49) |
| reverse | 1.1 / 9.7 / 9.7 (6) | 1.4 / 8.4 / 8.4 (6) | 1.4 / 4.5 / 15 (61) |
| speed limits | 8.8 / 30 / 125 (52) | 5.2 / 11 / 21 (52) | 8.0 / 24 / 60 (315) |
| traffic match | 33 / 112 / 145 (100) | 12 / 45 / 72 (100) | 7.9 / 21 / 31 (5344, **1 failed**) |
| typing round | 15 / 108 / 399 (194) | 10.0 / 38 / 158 (194) | 12 / 80 / 173 (2313) |
| walk | 19 / 75 / 79 (33) | 18 / 56 / 74 (33) | 25 / 68 / 105 (200) |
| seconds | 34 | 25 | 1,200 |
| failed | 0 | 0 | traffic match: HTTP 400 ×1 |
| plans without a connection | 45 | 45 | 58 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 744 / 5,285; 1,733, 0 again; 40,666; 31 s; 0; 0 | 873 / 5,231; 56, 68 again; 10,488; 27 s; 0; 0 | 1,251 / 7,891; 9,522, 13,446 again; 1,336,221; 263 s; 0; 0 |
| motis | 204 / 629; 578, 0 again; 4,328; 5 s; 0; 0 | 207 / 629; 0, 0 again; 2; 5 s; 0; 0 | 207 / 597; 133, 36 again; 1,411; 4 s; 0; 0 |
| geocoder | 16 / 208; 209, 0 again; 54,639; 3 s; 0; 0 | 21 / 205; 11, 11 again; 2,776; 2 s; 0; 0 | 177 / 606; 2,172, 628 again; 613,323; 48 s; 0; 0 |
| transit | 136 / 19; 0, 0 again; 4; 5 s; 0; 0 | 132 / 18; 0, 0 again; 0; 4 s; 0; 0 | 141 / 16; 0, 0 again; 2; 6 s; 0; 0 |
| traffic | 81 / 317; 0, 0 again; 0; 0 s; 0; 0 | 61 / 307; 0, 0 again; 0; 0 s; 0; 0 | 76 / 77; 0, 0 again; 0; 1 s; 0; 0 |
| places | 54 / 11; 0, 0 again; 0; 0 s; 0; 0 | 37 / 10; 0, 0 again; 0; 0 s; 0; 0 | 41 / 8; 0, 0 again; 2; 1 s; 0; 0 |
| gateway | 25 / 68; 26, 0 again; 0; 1 s; 0; 0 | 26 / 65; 0, 0 again; 0; 1 s; 0; 0 | 28 / 94; 1,282, 111 again; 29; 18 s; 4,816; 0 |
| machine: least memory available, MB | 11,998 | 11,909 | 11,326 |
| all waiting for memory / for the disk, % of the time | 0.2 / 7.6 | 0.2 / 1.7 | 0.2 / 4.3 |
| cores busy (of them the load generator) | 1.8 (0.1) | 2.0 (0.1) | 0.7 (0.1) |

