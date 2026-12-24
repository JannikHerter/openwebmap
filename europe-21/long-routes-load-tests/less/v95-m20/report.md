### Requests in: mix

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 74 / 171 / 209 (42) | 53 / 150 / 189 (42) | 58 / 148 / 171 (245) |
| car 150-600 km | 115 / 307 / 685 (27) | 64 / 299 / 464 (27) | 85 / 339 / 441 (139, **1 failed**) |
| car 30-150 km | 60 / 153 / 153 (19) | 35 / 129 / 129 (19) | 40 / 109 / 170 (144) |
| car 600-1400 km | 680 / 1,069 / 1,069 (6) | 583 / 711 / 711 (6) | 497 / 917 / 1,256 (72) |
| car < 30 km | 31 / 112 / 383 (51) | 25 / 88 / 325 (51) | 25 / 69 / 380 (372) |
| departures | 10 / 79 / 102 (40) | 11 / 28 / 102 (40) | 4.3 / 12 / 18 (65) |
| isochrone | 52 / 402 / 402 (4) | 56 / 306 / 306 (4) | 66 / 311 / 632 (21) |
| lanes | 12 / 29 / 46 (58) | 10 / 19 / 24 (58) | 9.7 / 20 / 28 (328) |
| map tile | 2.0 / 4.8 / 8.1 (200) | 2.1 / 5.7 / 7.3 (200) | 1.0 / 2.1 / 3.1 (10050) |
| matrix | 241 / 473 / 473 (3) | 190 / 437 / 437 (3) | 165 / 453 / 453 (17) |
| plan 30-300 km | 42 / 968 / 968 (14) | 44 / 955 / 955 (14) | 520 / 896 / 1,104 (20) |
| plan 300-900 km | 883 / 3,120 / 3,120 (3) | 806 / 2,177 / 2,177 (3) | 724 / 1,305 / 1,305 (8) |
| plan in a city | 90 / 515 / 815 (43) | 90 / 497 / 541 (43) | 200 / 553 / 698 (50) |
| reverse | 0.8 / 2.4 / 2.4 (7) | 1.7 / 3.5 / 3.5 (7) | 1.6 / 5.0 / 7.0 (79) |
| speed limits | 6.6 / 16 / 25 (54) | 4.4 / 14 / 19 (54) | 4.6 / 10 / 18 (319) |
| traffic match | 11 / 34 / 49 (100) | 8.7 / 26 / 37 (100) | 4.9 / 12 / 18 (5344) |
| typing round | 10 / 55 / 103 (193) | 6.1 / 19 / 31 (193) | 5.3 / 36 / 92 (2295) |
| walk | 19 / 57 / 251 (36) | 18 / 49 / 165 (36) | 16 / 40 / 89 (203) |
| seconds | 19 | 15 | 1,200 |
| failed | 0 | 0 | car 150-600 km: HTTP 400 ×1 |
| plans without a connection | 32 | 32 | 26 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 663 / 7,211; 3,502, 0 again; 26,200; 22 s; 0; 0 | 789 / 7,211; 0, 0 again; 0; 20 s; 0; 0 | 1,187 / 8,403; 7,949, 2,707 again; 55,346; 142 s; 5,469; 0 |
| motis | 305 / 1,036; 968, 0 again; 7,407; 7 s; 0; 0 | 333 / 1,036; 0, 0 again; 0; 6 s; 0; 0 | 311 / 1,232; 195, 0 again; 1,666; 13 s; 0; 0 |
| geocoder | 24 / 217; 202, 0 again; 57,189; 2 s; 0; 0 | 22 / 217; 0, 0 again; 0; 1 s; 0; 0 | 107 / 930; 1,156, 168 again; 327,398; 22 s; 0; 0 |
| transit | 186 / 44; 0, 0 again; 4; 8 s; 0; 0 | 190 / 44; 0, 0 again; 0; 7 s; 0; 0 | 190 / 42; 0, 0 again; 0; 16 s; 0; 0 |
| traffic | 69 / 427; 0, 0 again; 0; 0 s; 0; 0 | 58 / 427; 0, 0 again; 0; 0 s; 0; 0 | 62 / 294; 0, 0 again; 0; 1 s; 0; 0 |
| places | 51 / 15; 0, 0 again; 0; 0 s; 0; 0 | 35 / 15; 0, 0 again; 0; 0 s; 0; 0 | 37 / 13; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 26 / 65; 25, 0 again; 0; 1 s; 0; 0 | 26 / 65; 0, 0 again; 1; 1 s; 0; 0 | 29 / 97; 1,273, 196 again; 3; 14 s; 6,197; 0 |
| machine: least memory available, MB | 11,594 | 11,479 | 11,098 |
| all waiting for memory / for the disk, % of the time | 0.0 / 11.0 | 0.0 / 0.0 | 0.1 / 1.1 |
| cores busy (of them the load generator) | 2.2 (0.1) | 2.7 (0.1) | 0.4 (0.0) |

