### Requests in: de nl be lu at ch li fr mc gb ie es pt ad it mt dk se no fi is ee lv lt pl cz sk hu si hr ba rs me mk al gr bg ro md cy

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 103 / 248 / 511 (41) | 44 / 138 / 177 (41) | 98 / 382 / 713 (257) |
| car 150-600 km | 132 / 553 / 553 (17) | 43 / 314 / 314 (17) | 202 / 807 / 1,178 (146) |
| car 30-150 km | 68 / 364 / 586 (22) | 42 / 69 / 171 (22) | 73 / 284 / 804 (107) |
| car 600-1400 km | 766 / 2,565 / 2,565 (17) | 521 / 1,429 / 1,429 (17) | 696 / 1,988 / 2,694 (113) |
| car < 30 km | 55 / 369 / 2,124 (53) | 24 / 251 / 1,209 (53) | 38 / 249 / 449 (362) |
| departures | 11 / 124 / 208 (40) | 14 / 52 / 64 (40) | 4.0 / 18 / 1,074 (65) |
| isochrone | 15 / 282 / 282 (4) | 14 / 153 / 153 (4) | 46 / 499 / 733 (20) |
| lanes | 20 / 77 / 320 (59) | 11 / 18 / 26 (59) | 13 / 83 / 223 (316) |
| map tile | 2.9 / 6.7 / 17 (200) | 2.4 / 7.0 / 26 (200) | 1.2 / 26 / 152 (10050) |
| matrix | 28 / 380 / 380 (2) | 20 / 100 / 100 (2) | 197 / 507 / 1,091 (24) |
| plan 30-300 km | 76 / 606 / 606 (17) | 59 / 312 / 312 (17) | 88 / 385 / 519 (21) |
| plan 300-900 km | 98 / 4,106 / 4,106 (7) | 93 / 3,038 / 3,038 (7) | 62 / 851 / 851 (8) |
| plan in a city | 82 / 311 / 410 (36) | 73 / 166 / 181 (36) | 54 / 254 / 271 (49) |
| reverse | 1.4 / 4.4 / 4.4 (6) | 1.6 / 5.5 / 5.5 (6) | 1.2 / 3.1 / 212 (61) |
| speed limits | 11 / 73 / 290 (52) | 4.4 / 7.5 / 11 (52) | 6.2 / 88 / 187 (315) |
| traffic match | 19 / 82 / 225 (100) | 7.5 / 29 / 45 (100) | 6.3 / 92 / 244 (5344, **1 failed**) |
| typing round | 19 / 160 / 482 (194) | 7.1 / 24 / 51 (194) | 22 / 304 / 702 (2313) |
| walk | 22 / 101 / 114 (33) | 15 / 60 / 67 (33) | 21 / 76 / 209 (200) |
| seconds | 36 | 19 | 1,200 |
| failed | 0 | 0 | traffic match: HTTP 400 ×1 |
| plans without a connection | 45 | 45 | 58 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 771 / 7,624; 3,914, 0 again; 29,183; 24 s; 0; 0 | 872 / 7,624; 0, 0 again; 0; 21 s; 0; 0 | 1,252 / 9,491; 10,585, 4,042 again; 74,604; 171 s; 7,019; 0 |
| motis | 209 / 628; 578, 0 again; 4,324; 5 s; 0; 0 | 206 / 628; 0, 0 again; 0; 4 s; 0; 0 | 188 / 725; 97, 0 again; 886; 4 s; 0; 0 |
| geocoder | 16 / 223; 209, 0 again; 58,256; 3 s; 0; 0 | 16 / 223; 0, 0 again; 0; 2 s; 0; 0 | 242 / 732; 1,638, 468 again; 491,855; 35 s; 0; 0 |
| transit | 134 / 28; 0, 0 again; 3; 4 s; 0; 0 | 138 / 28; 0, 0 again; 0; 3 s; 0; 0 | 141 / 26; 0, 0 again; 0; 5 s; 0; 0 |
| traffic | 72 / 372; 0, 0 again; 0; 0 s; 0; 0 | 61 / 372; 0, 0 again; 0; 0 s; 0; 0 | 67 / 175; 0, 0 again; 0; 1 s; 0; 0 |
| places | 35 / 14; 0, 0 again; 0; 0 s; 0; 0 | 35 / 14; 0, 0 again; 0; 0 s; 0; 0 | 39 / 11; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 24 / 69; 26, 0 again; 1; 1 s; 0; 0 | 25 / 69; 0, 0 again; 1; 1 s; 0; 0 | 29 / 96; 1,225, 127 again; 4; 17 s; 5,397; 0 |
| machine: least memory available, MB | 11,936 | 11,624 | 11,336 |
| all waiting for memory / for the disk, % of the time | 0.0 / 26.5 | 0.0 / 0.2 | 0.4 / 11.0 |
| cores busy (of them the load generator) | 1.1 (0.1) | 2.0 (0.1) | 0.7 (0.0) |

