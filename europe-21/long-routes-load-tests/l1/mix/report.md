### Requests in: mix

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 79 / 193 / 220 (42) | 51 / 141 / 168 (42) | 71 / 210 / 375 (245) |
| car 150-600 km | 183 / 612 / 1,112 (27) | 65 / 270 / 503 (27) | 128 / 513 / 817 (139) |
| car 30-150 km | 104 / 252 / 252 (19) | 29 / 131 / 131 (19) | 55 / 228 / 516 (144) |
| car 600-1400 km | 1,079 / 3,590 / 3,590 (6) | 628 / 745 / 745 (6) | 656 / 1,602 / 2,166 (72) |
| car < 30 km | 41 / 142 / 666 (51) | 22 / 58 / 315 (51) | 34 / 155 / 684 (372) |
| departures | 5.2 / 114 / 274 (40) | 12 / 37 / 103 (40) | 4.3 / 12 / 18 (65) |
| isochrone | 50 / 480 / 480 (4) | 41 / 246 / 246 (4) | 80 / 313 / 1,035 (21) |
| lanes | 13 / 48 / 68 (58) | 9.3 / 25 / 38 (58) | 11 / 29 / 100 (328) |
| map tile | 3.5 / 6.3 / 13 (200) | 2.3 / 6.0 / 11 (200) | 1.1 / 4.4 / 60 (10050) |
| matrix | 331 / 464 / 464 (3) | 222 / 561 / 561 (3) | 226 / 730 / 730 (17) |
| plan 30-300 km | 60 / 222 / 222 (14) | 46 / 205 / 205 (14) | 82 / 382 / 723 (20) |
| plan 300-900 km | 355 / 3,572 / 3,572 (3) | 248 / 1,742 / 1,742 (3) | 222 / 577 / 577 (8) |
| plan in a city | 85 / 192 / 931 (43) | 69 / 165 / 209 (43) | 95 / 186 / 224 (50) |
| reverse | 0.8 / 1.2 / 1.2 (7) | 1.6 / 2.4 / 2.4 (7) | 1.5 / 12 / 60 (79) |
| speed limits | 7.3 / 29 / 37 (54) | 4.0 / 12 / 16 (54) | 5.0 / 14 / 106 (319) |
| traffic match | 25 / 73 / 115 (100) | 8.0 / 31 / 41 (100) | 5.2 / 18 / 75 (5344) |
| typing round | 18 / 187 / 519 (193) | 6.4 / 18 / 40 (193) | 7.6 / 87 / 264 (2295) |
| walk | 20 / 59 / 368 (36) | 20 / 49 / 137 (36) | 22 / 60 / 118 (203) |
| seconds | 32 | 14 | 1,200 |
| failed | 0 | 0 | 0 |
| plans without a connection | 38 | 38 | 38 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 611 / 5,022; 4,975, 0 again; 31,112; 19 s; 0; 0 | 779 / 5,022; 0, 0 again; 0; 17 s; 0; 0 | 1,198 / 8,295; 9,300, 2,906 again; 50,366; 156 s; 4,668; 0 |
| motis | 194 / 669; 620, 0 again; 4,378; 3 s; 0; 0 | 199 / 669; 0, 0 again; 0; 3 s; 0; 0 | 183 / 757; 88, 0 again; 864; 4 s; 0; 0 |
| geocoder | 30 / 214; 202, 0 again; 59,311; 3 s; 0; 0 | 27 / 214; 0, 0 again; 0; 1 s; 0; 0 | 144 / 1,118; 1,017, 29 again; 299,559; 25 s; 239; 0 |
| transit | 138 / 38; 0, 0 again; 4; 4 s; 0; 0 | 142 / 38; 0, 0 again; 0; 3 s; 0; 0 | 144 / 38; 0, 0 again; 1; 6 s; 0; 0 |
| traffic | 78 / 521; 0, 0 again; 0; 0 s; 0; 0 | 58 / 521; 0, 0 again; 0; 0 s; 0; 0 | 63 / 521; 0, 0 again; 0; 1 s; 0; 0 |
| places | 52 / 14; 0, 0 again; 0; 0 s; 0; 0 | 36 / 14; 0, 0 again; 0; 0 s; 0; 0 | 40 / 14; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 24 / 66; 24, 0 again; 0; 1 s; 0; 0 | 26 / 66; 0, 0 again; 0; 1 s; 0; 0 | 30 / 97; 1,250, 129 again; 3; 16 s; 6,344; 0 |
| machine: least memory available, MB | 12,236 | 11,920 | 11,511 |
| all waiting for memory / for the disk, % of the time | 0.0 / 28.7 | 0.0 / 0.0 | 0.2 / 3.8 |
| cores busy (of them the load generator) | 1.0 (0.1) | 2.1 (0.1) | 0.6 (0.0) |

