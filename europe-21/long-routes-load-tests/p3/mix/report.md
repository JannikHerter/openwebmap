### Requests in: mix

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 97 / 277 / 309 (42) | 41 / 119 / 127 (42) | 77 / 202 / 274 (245) |
| car 150-600 km | 221 / 811 / 943 (27) | 63 / 202 / 297 (27) | 162 / 403 / 588 (139) |
| car 30-150 km | 102 / 406 / 406 (19) | 27 / 119 / 119 (19) | 56 / 203 / 367 (144) |
| car 600-1400 km | 425 / 3,401 / 3,401 (6) | 389 / 638 / 638 (6) | 472 / 2,495 / 5,433 (72) |
| car < 30 km | 44 / 182 / 1,185 (51) | 19 / 53 / 267 (51) | 32 / 144 / 681 (372) |
| departures | 9.1 / 68 / 110 (40) | 11 / 29 / 75 (40) | 4.7 / 11 / 16 (65) |
| isochrone | 45 / 345 / 345 (4) | 43 / 225 / 225 (4) | 63 / 272 / 577 (21) |
| lanes | 12 / 27 / 49 (58) | 8.3 / 20 / 30 (58) | 10 / 22 / 31 (328) |
| map tile | 1.8 / 4.9 / 7.6 (200) | 1.8 / 5.6 / 8.7 (200) | 1.0 / 2.1 / 2.8 (10050) |
| matrix | 258 / 340 / 340 (3) | 218 / 358 / 358 (3) | 190 / 689 / 689 (17) |
| plan 30-300 km | 42 / 166 / 166 (14) | 42 / 154 / 154 (14) | 76 / 254 / 342 (20) |
| plan 300-900 km | 260 / 2,207 / 2,207 (3) | 212 / 1,479 / 1,479 (3) | 174 / 386 / 386 (8) |
| plan in a city | 67 / 163 / 397 (43) | 55 / 147 / 171 (43) | 78 / 176 / 185 (50) |
| reverse | 1.4 / 2.7 / 2.7 (7) | 1.4 / 3.7 / 3.7 (7) | 1.3 / 4.4 / 5.4 (79) |
| speed limits | 6.0 / 15 / 36 (54) | 3.7 / 13 / 16 (54) | 4.6 / 10 / 16 (319) |
| traffic match | 14 / 46 / 65 (100) | 8.6 / 21 / 27 (100) | 4.8 / 12 / 17 (5344) |
| typing round | 8.9 / 62 / 232 (193) | 6.0 / 16 / 32 (193) | 5.0 / 30 / 84 (2295) |
| walk | 17 / 47 / 251 (36) | 16 / 53 / 123 (36) | 16 / 37 / 95 (203) |
| seconds | 31 | 12 | 1,200 |
| failed | 0 | 0 | 0 |
| plans without a connection | 38 | 38 | 38 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 580 / 4,345; 4,298, 0 again; 188,036; 16 s; 0; 0 | 750 / 4,345; 0, 0 again; 0; 14 s; 0; 0 | 1,173 / 8,388; 7,822, 1,957 again; 735,824; 128 s; 2,669; 0 |
| motis | 189 / 669; 620, 0 again; 4,355; 2 s; 0; 0 | 202 / 669; 0, 0 again; 0; 2 s; 0; 0 | 190 / 757; 88, 0 again; 863; 4 s; 0; 0 |
| geocoder | 24 / 214; 202, 0 again; 56,889; 2 s; 0; 0 | 22 / 214; 0, 0 again; 0; 1 s; 0; 0 | 106 / 1,141; 1,004, 16 again; 284,276; 22 s; 160; 0 |
| transit | 130 / 13; 0, 0 again; 4; 3 s; 0; 0 | 128 / 13; 0, 0 again; 0; 3 s; 0; 0 | 135 / 13; 0, 0 again; 0; 6 s; 0; 0 |
| traffic | 81 / 593; 0, 0 again; 0; 0 s; 0; 0 | 61 / 593; 0, 0 again; 0; 0 s; 0; 0 | 76 / 593; 0, 0 again; 0; 1 s; 0; 0 |
| places | 51 / 24; 0, 0 again; 0; 0 s; 0; 0 | 35 / 24; 0, 0 again; 0; 0 s; 0; 0 | 38 / 24; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 25 / 65; 24, 0 again; 0; 1 s; 0; 0 | 26 / 65; 0, 0 again; 1; 1 s; 0; 0 | 28 / 97; 1,264, 126 again; 3; 15 s; 6,195; 0 |
| machine: least memory available, MB | 11,929 | 11,626 | 11,373 |
| all waiting for memory / for the disk, % of the time | 0.0 / 25.2 | 0.0 / 0.9 | 0.1 / 2.3 |
| cores busy (of them the load generator) | 0.9 (0.1) | 2.0 (0.1) | 0.4 (0.0) |

