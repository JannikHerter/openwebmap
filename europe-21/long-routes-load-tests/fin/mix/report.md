### Requests in: mix

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 127 / 375 / 560 (42) | 52 / 158 / 166 (42) | 110 / 367 / 631 (245) |
| car 150-600 km | 192 / 684 / 787 (27) | 74 / 275 / 471 (27) | 273 / 762 / 1,474 (139) |
| car 30-150 km | 107 / 327 / 327 (19) | 44 / 143 / 143 (19) | 90 / 407 / 1,078 (144) |
| car 600-1400 km | 572 / 2,509 / 2,509 (6) | 652 / 815 / 815 (6) | 727 / 5,092 / 11,661 (72) |
| car < 30 km | 47 / 186 / 492 (51) | 26 / 79 / 315 (51) | 52 / 249 / 1,128 (372) |
| departures | 13 / 105 / 201 (40) | 16 / 52 / 123 (40) | 5.0 / 17 / 23 (65) |
| isochrone | 85 / 711 / 711 (4) | 52 / 467 / 467 (4) | 105 / 333 / 1,018 (21) |
| lanes | 22 / 67 / 95 (58) | 12 / 34 / 54 (58) | 14 / 39 / 59 (328) |
| map tile | 2.7 / 7.4 / 11 (200) | 3.1 / 7.6 / 18 (200) | 1.3 / 2.6 / 5.4 (10050) |
| matrix | 567 / 611 / 611 (3) | 382 / 723 / 723 (3) | 299 / 1,264 / 1,264 (17) |
| plan 30-300 km | 82 / 315 / 315 (14) | 72 / 245 / 245 (14) | 86 / 431 / 559 (20) |
| plan 300-900 km | 483 / 2,749 / 2,749 (3) | 294 / 2,037 / 2,037 (3) | 218 / 507 / 507 (8) |
| plan in a city | 108 / 249 / 787 (43) | 89 / 239 / 284 (43) | 117 / 209 / 263 (50) |
| reverse | 1.5 / 3.5 / 3.5 (7) | 1.3 / 5.7 / 5.7 (7) | 1.5 / 6.5 / 10 (79) |
| speed limits | 13 / 37 / 95 (54) | 5.3 / 11 / 19 (54) | 6.1 / 24 / 39 (319) |
| traffic match | 26 / 85 / 132 (100) | 11 / 31 / 43 (100) | 6.9 / 20 / 32 (5344) |
| typing round | 17 / 116 / 183 (193) | 8.0 / 27 / 46 (193) | 7.7 / 55 / 173 (2295) |
| walk | 30 / 85 / 497 (36) | 22 / 72 / 201 (36) | 26 / 75 / 147 (203) |
| seconds | 33 | 16 | 1,200 |
| failed | 0 | 0 | 0 |
| plans without a connection | 38 | 38 | 38 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 578 / 7,404; 1,652, 0 again; 50,564; 24 s; 0; 0 | 698 / 7,404; 0, 0 again; 0; 20 s; 0; 0 | 1,175 / 8,451; 5,482, 3,505 again; 805,053; 197 s; 4,867; 0 |
| motis | 183 / 670; 620, 0 again; 4,368; 3 s; 0; 0 | 195 / 670; 0, 0 again; 0; 3 s; 0; 0 | 185 / 757; 88, 0 again; 862; 5 s; 0; 0 |
| geocoder | 28 / 214; 202, 0 again; 56,824; 4 s; 0; 0 | 27 / 214; 0, 0 again; 0; 2 s; 0; 0 | 159 / 1,086; 1,035, 47 again; 306,064; 33 s; 345; 0 |
| transit | 126 / 48; 0, 0 again; 4; 4 s; 0; 0 | 123 / 48; 0, 0 again; 0; 4 s; 0; 0 | 131 / 48; 0, 0 again; 0; 7 s; 0; 0 |
| traffic | 68 / 453; 0, 0 again; 0; 0 s; 0; 0 | 57 / 453; 0, 0 again; 0; 0 s; 0; 0 | 65 / 453; 0, 0 again; 0; 1 s; 0; 0 |
| places | 51 / 18; 0, 0 again; 0; 0 s; 0; 0 | 35 / 18; 0, 0 again; 0; 0 s; 0; 0 | 39 / 18; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 25 / 66; 24, 0 again; 0; 1 s; 0; 0 | 27 / 66; 0, 0 again; 1; 1 s; 0; 0 | 31 / 97; 1,289, 186 again; 5; 19 s; 6,513; 0 |
| machine: least memory available, MB | 12,199 | 11,992 | 11,546 |
| all waiting for memory / for the disk, % of the time | 0.0 / 15.3 | 0.0 / 0.0 | 0.2 / 3.7 |
| cores busy (of them the load generator) | 1.6 (0.1) | 2.3 (0.2) | 0.7 (0.0) |

