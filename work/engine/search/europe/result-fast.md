
### fast: 60 ms there and back, 20 Mbit/s, CPU 4x slower

| | 1st search: last letter | each letter | 2nd search: last letter | each letter |
|---|---|---|---|---|
| as it is | 152 / 589 | 162 / 587 | 127 / 570 | 132 / 844 |
| as it is: the answer near the map | 110 / 579 | 110 / 470 | 108 / 558 | 109 / 543 |
| only round trips | 60 / 120 | 60 / 180 | 60 / 240 | 60 / 180 |
| only round trips: the answer near the map | 60 / 120 | 60 / 120 | 60 / 240 | 60 / 180 |

### Per letter (of the case: only round trips)

| | trips | kB | requests | steps |
|---|---|---|---|---|
| search 1, letter 2 | 2 / 3 | 190 / 303 | 17 / 19 | 3 / 4 |
| search 1, letter 3 | 1 / 1 | 65 / 112 | 6 / 8 | 6 / 6 |
| search 1, letter 4 and 5 | 2 / 3 | 48 / 225 | 4 / 23 | 9 / 11 |
| search 1, later letters | 1 / 3 | 25 / 329 | 2 / 29 | 8 / 14 |
| search 1, the whole search | 16 / 30 | 995 / 2713 | 84 / 235 | 97 / 188 |
| search 2, letter 2 | 2 / 2 | 107 / 148 | 12 / 14 | 3 / 3 |
| search 2, letter 3 | 1 / 1 | 53 / 110 | 4 / 9 | 6 / 6 |
| search 2, letter 4 and 5 | 1 / 2 | 37 / 269 | 2 / 12 | 6 / 9 |
| search 2, later letters | 1 / 3 | 21 / 289 | 1 / 27 | 8 / 14 |
| search 2, the whole search | 18 / 49 | 1164 / 4523 | 92 / 420 | 122 / 250 |
CPU a letter, search 1, 4x: 78 / 173 ms
CPU a letter, search 2, 4x: 92 / 158 ms
details after the last letter, search 1: 139 / 259 ms, 2 / 67 kB
details after the last letter, search 2: 59 / 263 ms, 0 / 18 kB

### What is loaded, kB in the mean

| | 1st search: letter 2 | later letters | 2nd search: letter 2 | later letters |
|---|---|---|---|---|
| near, areas | 98 | 385 | 22 | 459 |
| near, tree | 81 | 318 | 68 | 367 |
| airports, tree | 0 | 115 | 0 | 107 |
| near, pages | 20 | 40 | 17 | 52 |
| far, areas | 0 | 45 | 0 | 76 |
| far, tree | 0 | 14 | 0 | 38 |
| near, houses | 0 | 5 | 0 | 27 |
| airports, pages | 0 | 20 | 0 | 4 |
| far, pages | 0 | 2 | 0 | 11 |
| far, houses | 0 | 3 | 0 | 7 |
| far, slips | 0 | 0 | 0 | 3 |
| near, slips | 0 | 0 | 0 | 2 |
memory of the module after search 1: 23 / 56 MB (middle / most)
memory of the module after search 2: 42 / 74 MB (middle / most)
