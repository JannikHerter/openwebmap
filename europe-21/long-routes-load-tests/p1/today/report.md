### Requests in: de nl be lu at ch li fr mc dk cz si

**Latency, p50 / p95 / p99 in ms (n)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| bike | 70 / 260 / 379 (44) | 39 / 141 / 201 (44) | 56 / 190 / 293 (62) |
| car 150-600 km | 207 / 749 / 921 (29) | 68 / 214 / 302 (29) | 96 / 257 / 262 (30) |
| car 30-150 km | 84 / 347 / 347 (19) | 33 / 127 / 127 (19) | 42 / 158 / 409 (40) |
| car 600-1400 km | 266 / 864 / 864 (6) | 247 / 474 / 474 (6) | 391 / 1,058 / 2,130 (22) |
| car < 30 km | 35 / 161 / 1,184 (56) | 18 / 90 / 271 (56) | 24 / 84 / 213 (100) |
| departures | 11 / 54 / 123 (40) | 14 / 33 / 79 (40) | 4.9 / 16 / 16 (15) |
| isochrone | 63 / 383 / 383 (4) | 55 / 332 / 332 (4) | 75 / 147 / 147 (3) |
| lanes | 12 / 28 / 55 (53) | 9.0 / 30 / 38 (53) | 9.8 / 20 / 136 (82) |
| map tile | 1.9 / 4.9 / 9.2 (200) | 2.4 / 6.5 / 20 (200) | 1.3 / 2.3 / 3.0 (2488) |
| matrix | 288 / 358 / 358 (3) | 226 / 445 / 445 (3) | 87 / 87 / 87 (1) |
| plan 30-300 km | 58 / 205 / 205 (12) | 49 / 172 / 172 (12) | 51 / 359 / 359 (2) |
| plan 300-900 km | 290 / 2,056 / 2,056 (4) | 243 / 1,589 / 1,589 (4) | 164 / 164 / 164 (1) |
| plan in a city | 72 / 162 / 412 (44) | 63 / 158 / 169 (44) | 105 / 193 / 193 (9) |
| reverse | 0.9 / 4.4 / 4.4 (8) | 0.7 / 9.2 / 9.2 (8) | 1.7 / 4.6 / 4.6 (22) |
| speed limits | 5.6 / 19 / 49 (47) | 4.0 / 9.2 / 14 (47) | 5.1 / 11 / 113 (78) |
| traffic match | 13 / 50 / 75 (100) | 9.4 / 28 / 52 (100) | 5.4 / 11 / 15 (1358) |
| typing round | 12 / 88 / 230 (192) | 7.0 / 25 / 87 (192) | 5.6 / 44 / 240 (598) |
| walk | 16 / 46 / 307 (39) | 15 / 63 / 123 (39) | 16 / 49 / 90 (52) |
| seconds | 25 | 12 | 300 |
| failed | 0 | 0 | 0 |
| plans without a connection | 36 | 36 | 4 |

**Per container: process at its highest / cached files at the end, MB; read from disk, MB, and of
the cached files that had been dropped before; major faults; CPU seconds; times held at its limit;
OOM kills (restarts: a killed service starts with new counters, the kernel's list has it)**

|  | cold | warm | 1× |
| --- | --- | --- | --- |
| valhalla | 570 / 3,485; 3,441, 0 again; 135,212; 16 s; 0; 0 | 638 / 3,485; 0, 0 again; 0; 14 s; 0; 0 | 1,106 / 5,237; 1,752, 0 again; 80,558; 31 s; 0; 0 |
| motis | 193 / 674; 624, 0 again; 4,420; 3 s; 0; 0 | 203 / 674; 0, 0 again; 0; 2 s; 0; 0 | 189 / 706; 32, 0 again; 292; 1 s; 0; 0 |
| geocoder | 34 / 264; 253, 0 again; 71,274; 3 s; 0; 0 | 34 / 264; 0, 0 again; 0; 2 s; 0; 0 | 106 / 638; 374, 0 again; 105,177; 7 s; 0; 0 |
| transit | 129 / 19; 0, 0 again; 4; 4 s; 0; 0 | 138 / 19; 0, 0 again; 0; 3 s; 0; 0 | 138 / 19; 0, 0 again; 0; 1 s; 0; 0 |
| traffic | 73 / 149; 0, 0 again; 0; 0 s; 0; 0 | 55 / 149; 0, 0 again; 0; 0 s; 0; 0 | 62 / 149; 0, 0 again; 0; 0 s; 0; 0 |
| places | 55 / 34; 2, 0 again; 17; 0 s; 0; 0 | 39 / 34; 0, 0 again; 0; 0 s; 0; 0 | 42 / 34; 0, 0 again; 0; 0 s; 0; 0 |
| gateway | 24 / 66; 26, 0 again; 16; 1 s; 0; 0 | 26 / 66; 0, 0 again; 1; 1 s; 0; 0 | 30 / 98; 321, 4 again; 3; 4 s; 1,504; 0 |
| machine: least memory available, MB | 12,199 | 11,915 | 11,669 |
| all waiting for memory / for the disk, % of the time | 0.0 / 19.5 | 0.0 / 0.0 | 0.0 / 1.7 |
| cores busy (of them the load generator) | 1.2 (0.1) | 2.2 (0.2) | 0.3 (0.0) |

