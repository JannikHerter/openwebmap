
### slow: 150 ms there and back, 1.6 Mbit/s, CPU 4x slower

| | 1st search: last letter | each letter | 2nd search: last letter | each letter |
|---|---|---|---|---|
| as it is | 1200 / 4103 | 1463 / 4951 | 1092 / 3858 | 1083 / 5912 |
| as it is: the answer near the map | 1125 / 4103 | 1378 / 4951 | 1082 / 3858 | 1054 / 5912 |
| only round trips | 150 / 300 | 150 / 450 | 150 / 600 | 150 / 450 |
| only round trips: the answer near the map | 150 / 300 | 150 / 300 | 150 / 600 | 150 / 450 |

### Per letter (of the case: only round trips)

| | trips | kB | requests | steps |
|---|---|---|---|---|
| search 1, letter 2 | 2 / 3 | 190 / 303 | 17 / 19 | 3 / 4 |
| search 1, letter 3 | 2 / 2 | 74 / 117 | 7 / 9 | 9 / 9 |
| search 1, letter 4 and 5 | 2 / 3 | 49 / 216 | 5 / 23 | 9 / 11 |
| search 1, later letters | 1 / 3 | 25 / 310 | 2 / 29 | 8 / 14 |
| search 1, the whole search | 17 / 32 | 995 / 2728 | 84 / 236 | 99 / 194 |
| search 2, letter 2 | 2 / 2 | 107 / 148 | 12 / 14 | 3 / 3 |
| search 2, letter 3 | 2 / 2 | 63 / 129 | 5 / 10 | 9 / 9 |
| search 2, letter 4 and 5 | 1 / 2 | 39 / 269 | 3 / 12 | 6 / 9 |
| search 2, later letters | 1 / 3 | 21 / 275 | 1 / 26 | 8 / 14 |
| search 2, the whole search | 20 / 52 | 1164 / 4435 | 93 / 407 | 124 / 251 |
CPU a letter, search 1, 4x: 58 / 95 ms
CPU a letter, search 2, 4x: 57 / 110 ms
details after the last letter, search 1: 339 / 906 ms, 2 / 67 kB
details after the last letter, search 2: 100 / 632 ms, 0 / 18 kB

### What is loaded, kB in the mean

| | 1st search: letter 2 | later letters | 2nd search: letter 2 | later letters |
|---|---|---|---|---|
| near, areas | 98 | 385 | 22 | 457 |
| near, tree | 81 | 318 | 68 | 367 |
| airports, tree | 0 | 115 | 0 | 107 |
| near, pages | 20 | 49 | 17 | 62 |
| far, areas | 0 | 45 | 0 | 70 |
| far, tree | 0 | 14 | 0 | 36 |
| near, houses | 0 | 5 | 0 | 27 |
| airports, pages | 0 | 20 | 0 | 4 |
| far, pages | 0 | 2 | 0 | 10 |
| far, houses | 0 | 3 | 0 | 7 |
| far, slips | 0 | 0 | 0 | 3 |
| near, slips | 0 | 0 | 0 | 2 |
memory of the module after search 1: 16 / 42 MB (middle / most)
memory of the module after search 2: 27 / 70 MB (middle / most)
