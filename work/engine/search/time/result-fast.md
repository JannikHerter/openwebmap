
### fast: 60 ms there and back, 20 Mbit/s, CPU 4x slower

| | 1st search: last letter | each letter | 2nd search: last letter | each letter |
|---|---|---|---|---|
| as it is | 297 / 1374 | 272 / 1974 | 425 / 1326 | 295 / 1908 |
| no CPU | 75 / 193 | 75 / 308 | 0 / 197 | 68 / 269 |
| no round trips | 247 / 1200 | 141 / 1614 | 382 / 1200 | 234 / 1916 |
| no limit of bytes | 335 / 1200 | 196 / 1581 | 390 / 1200 | 239 / 1800 |
| only round trips | 60 / 120 | 60 / 120 | 0 / 120 | 60 / 120 |
| only bytes | 12 / 70 | 11 / 105 | 0 / 79 | 6 / 75 |
| only CPU | 244 / 1200 | 123 / 1541 | 329 / 1327 | 223 / 1800 |

### Per letter (of the case: only round trips)

| | trips | kB | requests | steps |
|---|---|---|---|---|
| search 1, letter 2 | 2 / 3 | 195 / 344 | 17 / 20 | 3 / 4 |
| search 1, letter 3 | 1 / 1 | 49 / 110 | 4 / 8 | 6 / 6 |
| search 1, letter 4 and 5 | 2 / 2 | 27 / 192 | 3 / 15 | 6 / 9 |
| search 1, later letters | 1 / 2 | 12 / 290 | 1 / 22 | 7 / 11 |
| search 1, the whole search | 13 / 29 | 782 / 2522 | 59 / 202 | 80 / 168 |
| search 2, letter 2 | 2 / 2 | 124 / 187 | 12 / 13 | 3 / 3 |
| search 2, letter 3 | 1 / 1 | 40 / 89 | 3 / 7 | 6 / 6 |
| search 2, letter 4 and 5 | 1 / 2 | 19 / 175 | 1 / 11 | 6 / 9 |
| search 2, later letters | 1 / 2 | 7 / 197 | 1 / 18 | 7 / 11 |
| search 2, the whole search | 14 / 34 | 811 / 2683 | 73 / 207 | 111 / 224 |
CPU a letter, search 1, 4x: 168 / 323 ms
CPU a letter, search 2, 4x: 197 / 332 ms
