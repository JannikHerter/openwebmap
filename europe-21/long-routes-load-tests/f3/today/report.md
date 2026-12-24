### Requests in: de nl be lu at ch li fr mc dk cz si

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 98 / 674 / 777 (44) | 44 / 128 / 186 (44) | 115 / 492 / 1,024 (62) |
| car 150-600 km | 383 / 1,452 / 2,014 (29) | 73 / 233 / 336 (29) | 165 / 643 / 684 (30) |
| car 30-150 km | 159 / 1,646 / 1,646 (19) | 26 / 166 / 166 (19) | 61 / 521 / 802 (40) |
| car 600-1400 km | 334 / 2,822 / 2,822 (6) | 300 / 637 / 637 (6) | 462 / 2,496 / 3,923 (22) |
| car < 30 km | 49 / 467 / 2,395 (56) | 19 / 80 / 363 (56) | 35 / 382 / 605 (100) |
| departures | 9.1 / 351 / 560 (40) | 15 / 46 / 66 (40) | 4.6 / 36 / 36 (15) |
| isochrone | 94 / 640 / 640 (4) | 62 / 362 / 362 (4) | 89 / 172 / 172 (3) |
| lanes | 14 / 39 / 194 (53) | 10.0 / 26 / 27 (53) | 10 / 51 / 172 (82) |
| map tile | 2.6 / 72 / 97 (200) | 2.3 / 7.6 / 11 (200) | 1.3 / 20 / 148 (2488) |
| matrix | 351 / 426 / 426 (3) | 293 / 532 / 532 (3) | 99 / 99 / 99 (1) |
| plan 30-300 km | 56 / 793 / 793 (12) | 41 / 202 / 202 (12) | 50 / 590 / 590 (2) |
| plan 300-900 km | 328 / 3,720 / 3,720 (4) | 293 / 1,839 / 1,839 (4) | 188 / 188 / 188 (1) |
| plan in a city | 88 / 454 / 1,988 (44) | 71 / 167 / 230 (44) | 140 / 329 / 329 (9) |
| reverse | 0.8 / 1.2 / 1.2 (8) | 1.1 / 2.7 / 2.7 (8) | 1.7 / 70 / 253 (22) |
| speed limits | 6.8 / 32 / 96 (47) | 4.8 / 12 / 17 (47) | 5.3 / 28 / 113 (78) |
| traffic match | 22 / 159 / 233 (100) | 9.4 / 28 / 42 (100) | 5.7 / 60 / 195 (1358) |
| typing round | 15 / 303 / 1,019 (192) | 7.7 / 32 / 105 (192) | 12 / 238 / 656 (598) |
| walk | 20 / 243 / 625 (39) | 19 / 67 / 134 (39) | 19 / 104 / 126 (52) |
| seconds | 46 | 13 | 300 |
| failed | 0 | 0 | 0 |
| plans without a connection | 36 | 36 | 4 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 515 / 3,491; 3,446, 0 again; 135,245; 18 s; 0; 0 | 656 / 3,491; 0, 0 again; 0; 16 s; 0; 0 | 1,078 / 5,246; 1,755, 0 again; 80,586; 34 s; 0; 0 |
| motis | 182 / 673; 624, 0 again; 4,420; 3 s; 0; 0 | 190 / 673; 0, 0 again; 0; 3 s; 0; 0 | 186 / 705; 32, 0 again; 293; 1 s; 0; 0 |
| geocoder | 24 / 266; 253, 0 again; 77,317; 4 s; 0; 0 | 24 / 266; 0, 0 again; 0; 2 s; 0; 0 | 135 / 639; 373, 0 again; 109,420; 7 s; 0; 0 |
| transit | 131 / 25; 0, 0 again; 4; 4 s; 0; 0 | 135 / 25; 0, 0 again; 0; 3 s; 0; 0 | 139 / 25; 0, 0 again; 0; 1 s; 0; 0 |
| traffic | 72 / 135; 0, 0 again; 0; 0 s; 0; 0 | 54 / 135; 0, 0 again; 0; 0 s; 0; 0 | 57 / 135; 0, 0 again; 0; 0 s; 0; 0 |
| places | 52 / 26; 0, 0 again; 0; 0 s; 0; 0 | 35 / 26; 0, 0 again; 0; 0 s; 0; 0 | 36 / 26; 0, 0 again; 0; 0 s; 0; 0 |
| gateway | 23 / 68; 25, 0 again; 1; 1 s; 0; 0 | 26 / 68; 0, 0 again; 0; 1 s; 0; 0 | 27 / 94; 321, 4 again; 3; 4 s; 1,563; 0 |
| machine: least memory available, MB | 12,503 | 12,155 | 11,939 |
| all waiting for memory / for the disk, % of the time | 0.0 / 41.8 | 0.0 / 0.0 | 0.0 / 11.9 |
| cores busy (of them the load generator) | 0.7 (0.0) | 2.1 (0.2) | 0.2 (0.0) |

