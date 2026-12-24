### Requests in: mix

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 75 / 162 / 198 (42) | 52 / 168 / 180 (42) | 59 / 156 / 192 (245) |
| car 150-600 km | 112 / 327 / 659 (27) | 66 / 326 / 454 (27) | 89 / 369 / 515 (139, **1 failed**) |
| car 30-150 km | 61 / 149 / 149 (19) | 36 / 153 / 153 (19) | 41 / 122 / 191 (144) |
| car 600-1400 km | 648 / 1,080 / 1,080 (6) | 589 / 730 / 730 (6) | 527 / 994 / 1,358 (72) |
| car < 30 km | 33 / 111 / 397 (51) | 24 / 62 / 335 (51) | 26 / 78 / 360 (372) |
| departures | 9.3 / 95 / 150 (40) | 12 / 34 / 104 (40) | 4.6 / 11 / 17 (65) |
| isochrone | 63 / 459 / 459 (4) | 47 / 263 / 263 (4) | 64 / 299 / 607 (21) |
| lanes | 13 / 30 / 33 (58) | 10 / 25 / 26 (58) | 10.0 / 23 / 33 (328) |
| map tile | 1.9 / 5.9 / 10 (200) | 2.5 / 6.5 / 12 (200) | 1.1 / 2.2 / 3.0 (10050) |
| matrix | 254 / 436 / 436 (3) | 219 / 455 / 455 (3) | 167 / 565 / 565 (17) |
| plan 30-300 km | 44 / 933 / 933 (14) | 43 / 950 / 950 (14) | 564 / 968 / 1,164 (20) |
| plan 300-900 km | 829 / 3,153 / 3,153 (3) | 790 / 2,206 / 2,206 (3) | 758 / 1,336 / 1,336 (8) |
| plan in a city | 85 / 496 / 940 (43) | 105 / 495 / 510 (43) | 201 / 523 / 673 (50) |
| reverse | 1.9 / 3.2 / 3.2 (7) | 1.7 / 5.8 / 5.8 (7) | 1.5 / 5.6 / 6.0 (79) |
| speed limits | 6.8 / 12 / 32 (54) | 4.5 / 8.3 / 9.9 (54) | 5.0 / 11 / 20 (319) |
| traffic match | 13 / 45 / 63 (100) | 8.8 / 27 / 36 (100) | 5.2 / 13 / 19 (5344) |
| typing round | 11 / 57 / 102 (193) | 6.8 / 19 / 32 (193) | 5.3 / 33 / 92 (2295) |
| walk | 19 / 67 / 286 (36) | 19 / 73 / 148 (36) | 17 / 39 / 99 (203) |
| seconds | 19 | 15 | 1,200 |
| failed | 0 | 0 | car 150-600 km: HTTP 400 ×1 |
| plans without a connection | 32 | 32 | 26 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 699 / 7,211; 3,502, 0 again; 26,193; 22 s; 0; 0 | 794 / 7,211; 0, 0 again; 0; 20 s; 0; 0 | 1,212 / 7,947; 8,744, 3,507 again; 60,243; 149 s; 6,937; 0 |
| motis | 331 / 1,036; 968, 0 again; 7,408; 7 s; 0; 0 | 320 / 1,036; 0, 0 again; 0; 6 s; 0; 0 | 313 / 1,231; 196, 0 again; 1,666; 13 s; 0; 0 |
| geocoder | 27 / 217; 202, 0 again; 53,161; 2 s; 0; 0 | 35 / 217; 0, 0 again; 0; 1 s; 0; 0 | 106 / 1,135; 1,023, 35 again; 290,830; 22 s; 0; 0 |
| transit | 177 / 6; 0, 0 again; 0; 7 s; 0; 0 | 216 / 6; 0, 0 again; 0; 7 s; 0; 0 | 185 / 6; 0, 0 again; 0; 16 s; 0; 0 |
| traffic | 68 / 437; 0, 0 again; 0; 0 s; 0; 0 | 57 / 437; 0, 0 again; 0; 0 s; 0; 0 | 61 / 404; 0, 0 again; 0; 1 s; 0; 0 |
| places | 36 / 43; 0, 0 again; 0; 0 s; 0; 0 | 36 / 43; 0, 0 again; 0; 0 s; 0; 0 | 38 / 41; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 25 / 66; 24, 0 again; 1; 1 s; 0; 0 | 27 / 66; 0, 0 again; 0; 1 s; 0; 0 | 29 / 96; 1,282, 206 again; 4; 15 s; 6,451; 0 |
| machine: least memory available, MB | 11,591 | 11,406 | 10,925 |
| all waiting for memory / for the disk, % of the time | 0.0 / 7.7 | 0.0 / 0.0 | 0.2 / 1.1 |
| cores busy (of them the load generator) | 2.3 (0.1) | 2.7 (0.1) | 0.5 (0.0) |

