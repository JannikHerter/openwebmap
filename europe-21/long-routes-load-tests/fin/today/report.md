### Requests in: de nl be lu at ch li fr mc dk cz si

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 111 / 452 / 626 (44) | 55 / 158 / 248 (44) | 65 / 240 / 302 (244) |
| car 150-600 km | 301 / 1,286 / 1,508 (29) | 83 / 361 / 380 (29) | 108 / 353 / 406 (144) |
| car 30-150 km | 113 / 549 / 549 (19) | 38 / 143 / 143 (19) | 49 / 181 / 322 (147) |
| car 600-1400 km | 330 / 2,049 / 2,049 (6) | 289 / 673 / 673 (6) | 511 / 1,080 / 2,516 (74) |
| car < 30 km | 45 / 265 / 6,078 (56) | 24 / 79 / 932 (56) | 32 / 99 / 366 (375) |
| departures | 17 / 136 / 191 (40) | 16 / 54 / 116 (40) | 5.2 / 17 / 23 (65) |
| isochrone | 90 / 567 / 567 (4) | 96 / 433 / 433 (4) | 86 / 853 / 853 (18) |
| lanes | 16 / 43 / 52 (53) | 13 / 33 / 45 (53) | 12 / 23 / 31 (316) |
| map tile | 2.3 / 7.1 / 24 (200) | 3.2 / 8.1 / 16 (200) | 1.3 / 2.6 / 4.8 (10050) |
| matrix | 464 / 967 / 967 (3) | 418 / 639 / 639 (3) | 232 / 617 / 617 (16) |
| plan 30-300 km | 78 / 310 / 310 (12) | 57 / 224 / 224 (12) | 181 / 320 / 479 (23) |
| plan 300-900 km | 331 / 3,362 / 3,362 (4) | 329 / 2,224 / 2,224 (4) | 254 / 541 / 541 (6) |
| plan in a city | 100 / 267 / 733 (44) | 91 / 222 / 302 (44) | 127 / 247 / 267 (49) |
| reverse | 1.5 / 4.9 / 4.9 (8) | 1.2 / 3.9 / 3.9 (8) | 1.8 / 6.5 / 13 (83) |
| speed limits | 8.1 / 23 / 50 (47) | 5.6 / 14 / 25 (47) | 5.5 / 11 / 17 (317) |
| traffic match | 23 / 75 / 118 (100) | 10 / 32 / 45 (100) | 5.6 / 15 / 22 (5344) |
| typing round | 19 / 162 / 458 (192) | 9.4 / 36 / 110 (192) | 7.1 / 46 / 145 (2291) |
| walk | 27 / 64 / 409 (39) | 24 / 102 / 227 (39) | 26 / 71 / 121 (209) |
| seconds | 43 | 17 | 1,200 |
| failed | 0 | 0 | 0 |
| plans without a connection | 36 | 36 | 30 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 606 / 3,576; 3,531, 0 again; 156,509; 25 s; 0; 0 | 627 / 3,576; 0, 0 again; 0; 20 s; 0; 0 | 1,188 / 6,448; 2,872, 0 again; 110,379; 161 s; 0; 0 |
| motis | 192 / 676; 624, 0 again; 4,417; 4 s; 0; 0 | 193 / 676; 0, 0 again; 0; 3 s; 0; 0 | 194 / 770; 95, 0 again; 900; 6 s; 0; 0 |
| geocoder | 28 / 268; 253, 0 again; 73,984; 5 s; 0; 0 | 29 / 268; 0, 0 again; 0; 3 s; 0; 0 | 132 / 1,123; 858, 0 again; 252,418; 31 s; 6; 0 |
| transit | 131 / 29; 0, 0 again; 4; 5 s; 0; 0 | 128 / 29; 0, 0 again; 0; 4 s; 0; 0 | 138 / 29; 0, 0 again; 0; 8 s; 0; 0 |
| traffic | 72 / 144; 2, 0 again; 17; 0 s; 0; 0 | 54 / 144; 0, 0 again; 0; 0 s; 0; 0 | 59 / 144; 0, 0 again; 0; 2 s; 0; 0 |
| places | 52 / 11; 0, 0 again; 0; 0 s; 0; 0 | 36 / 11; 0, 0 again; 0; 0 s; 0; 0 | 39 / 11; 0, 0 again; 0; 1 s; 0; 0 |
| gateway | 23 / 66; 26, 0 again; 17; 1 s; 0; 0 | 26 / 66; 0, 0 again; 0; 1 s; 0; 0 | 29 / 97; 1,295, 120 again; 4; 19 s; 6,453; 0 |
| machine: least memory available, MB | 12,460 | 12,227 | 11,713 |
| all waiting for memory / for the disk, % of the time | 0.0 / 24.1 | 0.0 / 0.0 | 0.0 / 1.4 |
| cores busy (of them the load generator) | 1.2 (0.1) | 2.3 (0.2) | 0.6 (0.0) |

