
### slow: 150 ms there and back, 1.6 Mbit/s, CPU 4x slower

| | 1st search: last letter | each letter | 2nd search: last letter | each letter |
|---|---|---|---|---|
| as it is | 1018 / 3401 | 1385 / 5693 | 838 / 3813 | 1066 / 4088 |
| no CPU | 783 / 3018 | 1317 / 5303 | 411 / 3401 | 778 / 4846 |
| no round trips | 774 / 3955 | 1105 / 5384 | 782 / 2825 | 725 / 4891 |
| no limit of bytes | 397 / 1480 | 370 / 1800 | 468 / 1200 | 358 / 1800 |
| only round trips | 150 / 300 | 150 / 300 | 0 / 300 | 150 / 300 |
| only bytes | 424 / 3039 | 974 / 5139 | 198 / 3101 | 441 / 4356 |
| only CPU | 250 / 1200 | 125 / 1632 | 351 / 1200 | 232 / 1704 |

### Per letter (of the case: only round trips)

| | trips | kB | requests | steps |
|---|---|---|---|---|
| search 1, letter 2 | 2 / 3 | 195 / 344 | 17 / 20 | 3 / 4 |
| search 1, letter 3 | 1 / 2 | 49 / 125 | 4 / 8 | 6 / 9 |
| search 1, letter 4 and 5 | 2 / 2 | 27 / 192 | 3 / 15 | 6 / 9 |
| search 1, later letters | 1 / 2 | 12 / 300 | 1 / 21 | 7 / 11 |
| search 1, the whole search | 14 / 29 | 776 / 2504 | 60 / 202 | 82 / 168 |
| search 2, letter 2 | 2 / 2 | 124 / 187 | 12 / 13 | 3 / 3 |
| search 2, letter 3 | 1 / 2 | 40 / 91 | 3 / 7 | 6 / 9 |
| search 2, letter 4 and 5 | 1 / 2 | 19 / 175 | 1 / 11 | 6 / 9 |
| search 2, later letters | 1 / 2 | 9 / 211 | 1 / 18 | 7 / 11 |
| search 2, the whole search | 15 / 34 | 816 / 2674 | 73 / 206 | 108 / 225 |
CPU a letter, search 1, 4x: 127 / 179 ms
CPU a letter, search 2, 4x: 134 / 287 ms
