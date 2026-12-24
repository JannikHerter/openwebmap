### Requests in: mix

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 90 / 281 / 379 (42) | 54 / 173 / 204 (42) | 81 / 354 / 996 (245) |
| car 150-600 km | 217 / 715 / 1,036 (27) | 71 / 274 / 365 (27) | 137 / 539 / 719 (139) |
| car 30-150 km | 117 / 565 / 565 (19) | 39 / 146 / 146 (19) | 64 / 268 / 596 (144) |
| car 600-1400 km | 742 / 5,301 / 5,301 (6) | 519 / 840 / 840 (6) | 575 / 1,844 / 2,129 (72) |
| car < 30 km | 46 / 179 / 1,109 (51) | 22 / 60 / 327 (51) | 37 / 219 / 773 (372) |
| departures | 6.4 / 218 / 446 (40) | 14 / 35 / 88 (40) | 4.7 / 31 / 204 (65) |
| isochrone | 53 / 469 / 469 (4) | 49 / 289 / 289 (4) | 87 / 348 / 765 (21) |
| lanes | 15 / 74 / 205 (58) | 10 / 27 / 36 (58) | 11 / 56 / 148 (328) |
| map tile | 2.8 / 8.6 / 91 (200) | 2.5 / 6.4 / 14 (200) | 1.2 / 24 / 143 (10050) |
| matrix | 405 / 691 / 691 (3) | 252 / 559 / 559 (3) | 202 / 797 / 797 (17) |
| plan 30-300 km | 62 / 268 / 268 (14) | 51 / 212 / 212 (14) | 84 / 308 / 432 (20) |
| plan 300-900 km | 390 / 3,399 / 3,399 (3) | 284 / 1,693 / 1,693 (3) | 193 / 467 / 467 (8) |
| plan in a city | 81 / 197 / 1,359 (43) | 69 / 172 / 200 (43) | 92 / 232 / 346 (50) |
| reverse | 0.9 / 1.2 / 1.2 (7) | 2.1 / 3.0 / 3.0 (7) | 1.3 / 55 / 272 (79) |
| speed limits | 8.6 / 32 / 56 (54) | 4.7 / 9.2 / 24 (54) | 5.0 / 23 / 117 (319) |
| traffic match | 23 / 120 / 192 (100) | 9.1 / 28 / 35 (100) | 5.3 / 40 / 164 (5344) |
| typing round | 17 / 203 / 542 (193) | 6.9 / 20 / 38 (193) | 11 / 198 / 482 (2295) |
| walk | 23 / 213 / 409 (36) | 20 / 59 / 181 (36) | 21 / 75 / 134 (203) |
| seconds | 40 | 15 | 1,200 |
| failed | 0 | 0 | 0 |
| plans without a connection | 38 | 38 | 38 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 689 / 4,852; 4,805, 0 again; 29,898; 20 s; 0; 0 | 847 / 4,852; 0, 0 again; 0; 17 s; 0; 0 | 1,149 / 9,456; 7,845, 1,574 again; 41,755; 145 s; 1,356; 0 |
| motis | 183 / 669; 619, 0 again; 4,370; 3 s; 0; 0 | 201 / 669; 0, 0 again; 0; 3 s; 0; 0 | 187 / 757; 88, 0 again; 865; 4 s; 0; 0 |
| geocoder | 24 / 215; 202, 0 again; 59,257; 3 s; 0; 0 | 32 / 215; 0, 0 again; 0; 1 s; 0; 0 | 148 / 654; 1,223, 235 again; 365,269; 26 s; 0; 0 |
| transit | 127 / 26; 0, 0 again; 3; 4 s; 0; 0 | 132 / 26; 0, 0 again; 0; 3 s; 0; 0 | 143 / 23; 0, 0 again; 1; 6 s; 0; 0 |
| traffic | 70 / 529; 0, 0 again; 0; 0 s; 0; 0 | 60 / 529; 0, 0 again; 0; 0 s; 0; 0 | 63 / 313; 0, 0 again; 0; 1 s; 0; 0 |
| places | 35 / 19; 0, 0 again; 0; 0 s; 0; 0 | 35 / 19; 0, 0 again; 0; 0 s; 0; 0 | 39 / 16; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 24 / 67; 25, 0 again; 2; 1 s; 0; 0 | 26 / 67; 0, 0 again; 0; 1 s; 0; 0 | 31 / 97; 1,297, 126 again; 3; 17 s; 6,035; 0 |
| machine: least memory available, MB | 12,306 | 12,022 | 11,677 |
| all waiting for memory / for the disk, % of the time | 0.0 / 37.5 | 0.0 / 0.0 | 0.1 / 7.8 |
| cores busy (of them the load generator) | 0.8 (0.1) | 2.0 (0.1) | 0.6 (0.0) |

