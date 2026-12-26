## two, usual
`*` starts the second thread. Milliseconds, main → #997 (two), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 4142 / 4142 | 11 → 10 | 74 → 76 | 178 → 171 | 722 → 704 | 71 / 76 | 75 / 77 | 0.98 |
| trips, all | 588 / 588 | 263 → 253 | 1,059 → 1,118 | 1,656 → 1,555 | 2,277 → 2,434 | 1,050 / 1,094 | 1,122 / 1,079 | 1.00 |
| trips in a city | 336 / 336 | 188 → 200 | 688 → 751 | 997 → 1,122 | 1,599 → 1,398 | 667 / 709 | 761 / 704 | 1.00 |
| trips 30-300 km | 200 / 200 | 418 → 404 | 1,098 → 1,118 | 1,376 → 1,363 | 1,646 → 1,555 | 1,098 / 1,094 | 1,137 / 1,079 | 0.98 |
| departures | 616 / 616 | 5.8 → 5.8 | 37 → 29 | 93 → 69 | 240 → 170 | 34 / 42 | 28 / 30 | 0.94 |
| car < 30 km, now | 676 / 676 | 30 → 32 | 154 → 172 | 484 → 396 | 4,493 → 5,125 | 170 / 148 | 176 / 162 | 1.02 |
| car 30-150 km, now | 268 / 268 | 51 → 52 | 273 → 236 | 448 → 429 | 674 → 717 | 281 / 254 | 286 / 213 | 1.00 |
| car 150-500 km, now | 188 / 188 | 97 → 100 | 367 → 352 | 895 → 668 | 902 → 738 | 421 / 353 | 363 / 336 | 1.01 |
| car 500-1000 km * | 132 / 132 | 562 → 421 | 1,573 → 1,508 | 2,330 → 1,930 | 2,334 → 2,861 | 1,522 / 1,649 | 1,508 / 1,487 | 0.80 |
| car over 1000 km | 66 / 66 | 804 → 793 | 1,811 → 1,779 | 2,080 → 2,278 | 2,080 → 2,278 | 1,849 / 1,801 | 2,061 / 1,779 | 0.94 |
| bike | 438 / 438 | 81 → 81 | 322 → 318 | 537 → 495 | 1,147 → 852 | 282 / 376 | 354 / 285 | 0.99 |
| walk | 356 / 356 | 21 → 22 | 102 → 100 | 159 → 243 | 222 → 317 | 98 / 109 | 115 / 98 | 1.02 |
| lanes, speed limits | 1140 / 1140 | 12 → 11 | 114 → 137 | 305 → 307 | 626 → 671 | 118 / 112 | 140 / 137 | 1.01 |
| traffic match | 9582 / 9582 | 6.3 → 6.5 | 28 → 28 | 56 → 58 | 361 → 364 | 27 / 28 | 29 / 26 | 1.02 |
| map tile | 18082 / 18082 | 1.4 → 1.4 | 5.2 → 5.2 | 10.0 → 9.5 | 106 → 66 | 5.1 / 5.3 | 5.3 / 5.0 | 0.98 |

- turn 1 main: cores busy 1.86, CPU of Valhalla 183 s, MOTIS 66 s; own memory of Valhalla 1352 MB, threads 37, waited for a core: valhalla 17.2 s, motis 5.6 s, geocoder 11.2 s, transit 5.6 s; read again 3664 MB, disk waits 66104; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 main: cores busy 1.93, CPU of Valhalla 194 s, MOTIS 69 s; own memory of Valhalla 1261 MB, threads 37, waited for a core: valhalla 18.9 s, motis 6.4 s, geocoder 11.7 s, transit 6.4 s; read again 3683 MB, disk waits 64287; killed 0, restarts 0; errors none
- turn 3 two: cores busy 1.96, CPU of Valhalla 196 s, MOTIS 68 s; own memory of Valhalla 1417 MB, threads 37, waited for a core: valhalla 20.1 s, motis 6.2 s, geocoder 11.6 s, transit 6.2 s; read again 3932 MB, disk waits 66529; killed 0, restarts 0; errors none
- turn 4 two: cores busy 1.90, CPU of Valhalla 189 s, MOTIS 65 s; own memory of Valhalla 1464 MB, threads 37, waited for a core: valhalla 18.2 s, motis 5.8 s, geocoder 11.0 s, transit 6.1 s; read again 3912 MB, disk waits 67965; killed 0, restarts 0; errors none

### Whole turns

- turn 1 main: most own memory 1516 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 6 main: most own memory 1408 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 3 two: most own memory 1617 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 4 two: most own memory 1651 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
## two, threads
`*` starts the second thread. Milliseconds, main → #997 (two), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 4142 / 4142 | 12 → 12 | 88 → 102 | 208 → 218 | 835 → 803 | 92 / 86 | 108 / 96 | 1.02 |
| trips, all | 588 / 588 | 277 → 314 | 1,183 → 1,435 | 1,926 → 2,148 | 2,684 → 3,069 | 1,183 / 1,225 | 1,463 / 1,251 | 1.09 |
| trips in a city | 336 / 336 | 205 → 219 | 767 → 1,048 | 1,093 → 1,464 | 1,956 → 2,070 | 822 / 757 | 1,127 / 911 | 1.10 |
| trips 30-300 km | 200 / 200 | 474 → 486 | 1,183 → 1,459 | 1,521 → 1,989 | 1,670 → 2,075 | 1,232 / 1,126 | 1,460 / 1,216 | 1.08 |
| departures | 616 / 616 | 6.7 → 7.2 | 37 → 38 | 89 → 95 | 194 → 259 | 49 / 32 | 38 / 35 | 1.03 |
| car < 30 km, now | 278 / 278 | 44 → 45 | 297 → 358 | 1,602 → 1,430 | 3,837 → 3,309 | 311 / 297 | 396 / 358 | 1.04 |
| car < 30 km, no time * | 284 / 284 | 77 → 69 | 252 → 338 | 410 → 542 | 462 → 784 | 299 / 203 | 338 / 317 | 0.91 |
| car 30-150 km, now | 112 / 112 | 65 → 72 | 455 → 413 | 680 → 733 | 709 → 838 | 467 / 455 | 370 / 525 | 1.06 |
| car 30-150 km, no time * | 98 / 98 | 151 → 128 | 461 → 625 | 697 → 952 | 697 → 952 | 473 / 408 | 592 / 625 | 0.91 |
| car 150-500 km, now | 90 / 90 | 109 → 105 | 431 → 493 | 575 → 916 | 575 → 916 | 559 / 362 | 493 / 483 | 1.06 |
| car 150-500 km, no time * | 92 / 92 | 277 → 247 | 910 → 1,054 | 1,308 → 1,302 | 1,308 → 1,302 | 975 / 844 | 954 / 1,154 | 0.88 |
| car 500-1000 km * | 490 / 490 | 532 → 490 | 1,707 → 1,841 | 2,945 → 3,192 | 3,919 → 4,217 | 1,919 / 1,635 | 1,742 / 1,841 | 0.89 |
| car over 1000 km | 144 / 144 | 757 → 742 | 1,962 → 2,184 | 2,866 → 3,643 | 3,208 → 4,146 | 2,188 / 1,886 | 2,237 / 2,184 | 1.02 |
| bike | 368 / 368 | 98 → 112 | 432 → 518 | 687 → 1,036 | 1,245 → 1,525 | 438 / 403 | 509 / 518 | 1.05 |
| walk | 338 / 338 | 23 → 24 | 124 → 153 | 267 → 290 | 352 → 409 | 153 / 96 | 113 / 176 | 1.05 |
| lanes, speed limits | 978 / 978 | 14 → 15 | 145 → 158 | 288 → 385 | 618 → 1,076 | 147 / 139 | 164 / 154 | 1.03 |
| traffic match | 9582 / 9582 | 7.8 → 8.3 | 39 → 61 | 96 → 220 | 2,671 → 1,117 | 42 / 35 | 58 / 66 | 1.06 |
| map tile | 18082 / 18082 | 1.6 → 1.6 | 5.7 → 5.9 | 11 → 12 | 51 → 69 | 5.9 / 5.4 | 6.0 / 5.8 | 0.99 |

- turn 1 main: cores busy 2.42, CPU of Valhalla 316 s, MOTIS 67 s; own memory of Valhalla 1516 MB, threads 36, waited for a core: valhalla 36.1 s, motis 9.1 s, geocoder 14.8 s, transit 7.4 s; read again 7466 MB, disk waits 99699; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 main: cores busy 2.38, CPU of Valhalla 309 s, MOTIS 68 s; own memory of Valhalla 1408 MB, threads 37, waited for a core: valhalla 31.9 s, motis 9.2 s, geocoder 13.8 s, transit 7.5 s; read again 6992 MB, disk waits 92153; killed 0, restarts 0; errors none
- turn 3 two: cores busy 2.54, CPU of Valhalla 325 s, MOTIS 71 s; own memory of Valhalla 1617 MB, threads 38, waited for a core: valhalla 45.7 s, motis 11.1 s, geocoder 15.5 s, transit 8.5 s; read again 6345 MB, disk waits 88188; killed 0, restarts 0; errors none
- turn 4 two: cores busy 2.47, CPU of Valhalla 320 s, MOTIS 67 s; own memory of Valhalla 1651 MB, threads 37, waited for a core: valhalla 45.5 s, motis 9.8 s, geocoder 14.6 s, transit 7.9 s; read again 7594 MB, disk waits 93133; killed 0, restarts 0; errors none

### Whole turns

- turn 1 main: most own memory 1516 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 6 main: most own memory 1408 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 3 two: most own memory 1617 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 4 two: most own memory 1651 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
## zero, usual
`*` starts the second thread. Milliseconds, main → #997 (zero), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 4142 / 4142 | 11 → 10 | 74 → 71 | 178 → 166 | 722 → 684 | 71 / 76 | 70 / 72 | 0.99 |
| trips, all | 588 / 588 | 263 → 251 | 1,059 → 1,015 | 1,656 → 1,688 | 2,277 → 3,023 | 1,050 / 1,094 | 1,015 / 1,025 | 1.00 |
| trips in a city | 336 / 336 | 188 → 187 | 688 → 697 | 997 → 1,266 | 1,599 → 3,023 | 667 / 709 | 707 / 685 | 1.00 |
| trips 30-300 km | 200 / 200 | 418 → 408 | 1,098 → 1,025 | 1,376 → 1,425 | 1,646 → 1,472 | 1,098 / 1,094 | 1,176 / 965 | 1.01 |
| departures | 616 / 616 | 5.8 → 5.7 | 37 → 33 | 93 → 73 | 240 → 228 | 34 / 42 | 31 / 34 | 0.94 |
| car < 30 km, now | 676 / 676 | 30 → 33 | 154 → 139 | 484 → 378 | 4,493 → 4,733 | 170 / 148 | 153 / 136 | 1.00 |
| car 30-150 km, now | 268 / 268 | 51 → 53 | 273 → 250 | 448 → 452 | 674 → 595 | 281 / 254 | 277 / 250 | 1.02 |
| car 150-500 km, now | 188 / 188 | 97 → 100 | 367 → 371 | 895 → 484 | 902 → 494 | 421 / 353 | 371 / 378 | 1.02 |
| car 500-1000 km * | 132 / 132 | 562 → 510 | 1,573 → 1,474 | 2,330 → 1,824 | 2,334 → 2,634 | 1,522 / 1,649 | 1,334 / 1,531 | 0.98 |
| car over 1000 km | 66 / 66 | 804 → 784 | 1,811 → 1,817 | 2,080 → 2,173 | 2,080 → 2,173 | 1,849 / 1,801 | 1,822 / 1,790 | 0.95 |
| bike | 438 / 438 | 81 → 79 | 322 → 267 | 537 → 537 | 1,147 → 743 | 282 / 376 | 364 / 246 | 0.99 |
| walk | 356 / 356 | 21 → 20 | 102 → 91 | 159 → 185 | 222 → 585 | 98 / 109 | 96 / 91 | 1.00 |
| lanes, speed limits | 1140 / 1140 | 12 → 11 | 114 → 122 | 305 → 244 | 626 → 744 | 118 / 112 | 122 / 128 | 1.00 |
| traffic match | 9582 / 9582 | 6.3 → 6.3 | 28 → 28 | 56 → 60 | 361 → 215 | 27 / 28 | 27 / 28 | 1.01 |
| map tile | 18082 / 18082 | 1.4 → 1.4 | 5.2 → 4.9 | 10.0 → 9.0 | 106 → 59 | 5.1 / 5.3 | 5.0 / 4.9 | 0.95 |

- turn 1 main: cores busy 1.86, CPU of Valhalla 183 s, MOTIS 66 s; own memory of Valhalla 1352 MB, threads 37, waited for a core: valhalla 17.2 s, motis 5.6 s, geocoder 11.2 s, transit 5.6 s; read again 3664 MB, disk waits 66104; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 main: cores busy 1.93, CPU of Valhalla 194 s, MOTIS 69 s; own memory of Valhalla 1261 MB, threads 37, waited for a core: valhalla 18.9 s, motis 6.4 s, geocoder 11.7 s, transit 6.4 s; read again 3683 MB, disk waits 64287; killed 0, restarts 0; errors none
- turn 2 zero: cores busy 1.87, CPU of Valhalla 184 s, MOTIS 65 s; own memory of Valhalla 1440 MB, threads 37, waited for a core: valhalla 16.8 s, motis 5.9 s, geocoder 10.9 s, transit 5.7 s; read again 3966 MB, disk waits 68244; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 5 zero: cores busy 1.91, CPU of Valhalla 190 s, MOTIS 67 s; own memory of Valhalla 1407 MB, threads 37, waited for a core: valhalla 18.4 s, motis 6.0 s, geocoder 11.5 s, transit 6.3 s; read again 3900 MB, disk waits 68627; killed 0, restarts 0; errors none

### Whole turns

- turn 1 main: most own memory 1516 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 6 main: most own memory 1408 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 2 zero: most own memory 1575 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 5 zero: most own memory 1528 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
## zero, threads
`*` starts the second thread. Milliseconds, main → #997 (zero), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 4142 / 4142 | 12 → 14 | 88 → 100 | 208 → 260 | 835 → 906 | 92 / 86 | 105 / 96 | 1.07 |
| trips, all | 588 / 588 | 277 → 311 | 1,183 → 1,277 | 1,926 → 2,356 | 2,684 → 2,650 | 1,183 / 1,225 | 1,385 / 1,221 | 1.06 |
| trips in a city | 336 / 336 | 205 → 229 | 767 → 945 | 1,093 → 1,431 | 1,956 → 1,945 | 822 / 757 | 860 / 1,097 | 1.05 |
| trips 30-300 km | 200 / 200 | 474 → 482 | 1,183 → 1,227 | 1,521 → 1,990 | 1,670 → 2,646 | 1,232 / 1,126 | 1,245 / 1,148 | 1.08 |
| departures | 616 / 616 | 6.7 → 7.2 | 37 → 38 | 89 → 97 | 194 → 167 | 49 / 32 | 44 / 32 | 1.07 |
| car < 30 km, now | 278 / 278 | 44 → 43 | 297 → 359 | 1,602 → 1,578 | 3,837 → 3,726 | 311 / 297 | 355 / 419 | 1.06 |
| car < 30 km, no time * | 284 / 284 | 77 → 77 | 252 → 306 | 410 → 504 | 462 → 745 | 299 / 203 | 286 / 307 | 1.07 |
| car 30-150 km, now | 112 / 112 | 65 → 69 | 455 → 345 | 680 → 630 | 709 → 717 | 467 / 455 | 277 / 374 | 1.00 |
| car 30-150 km, no time * | 98 / 98 | 151 → 166 | 461 → 453 | 697 → 755 | 697 → 755 | 473 / 408 | 397 / 518 | 1.05 |
| car 150-500 km, now | 90 / 90 | 109 → 106 | 431 → 417 | 575 → 594 | 575 → 594 | 559 / 362 | 417 / 413 | 1.01 |
| car 150-500 km, no time * | 92 / 92 | 277 → 285 | 910 → 1,108 | 1,308 → 1,281 | 1,308 → 1,281 | 975 / 844 | 1,209 / 851 | 1.03 |
| car 500-1000 km * | 490 / 490 | 532 → 551 | 1,707 → 1,860 | 2,945 → 2,763 | 3,919 → 4,848 | 1,919 / 1,635 | 1,826 / 1,874 | 1.03 |
| car over 1000 km | 144 / 144 | 757 → 743 | 1,962 → 2,278 | 2,866 → 3,202 | 3,208 → 3,500 | 2,188 / 1,886 | 2,370 / 2,238 | 1.03 |
| bike | 368 / 368 | 98 → 109 | 432 → 520 | 687 → 913 | 1,245 → 1,641 | 438 / 403 | 520 / 426 | 1.06 |
| walk | 338 / 338 | 23 → 23 | 124 → 145 | 267 → 233 | 352 → 343 | 153 / 96 | 123 / 151 | 1.06 |
| lanes, speed limits | 978 / 978 | 14 → 15 | 145 → 152 | 288 → 342 | 618 → 599 | 147 / 139 | 147 / 155 | 1.05 |
| traffic match | 9582 / 9582 | 7.8 → 8.2 | 39 → 50 | 96 → 194 | 2,671 → 755 | 42 / 35 | 48 / 53 | 1.06 |
| map tile | 18082 / 18082 | 1.6 → 1.7 | 5.7 → 5.8 | 11 → 11 | 51 → 49 | 5.9 / 5.4 | 5.9 / 5.7 | 1.07 |

- turn 1 main: cores busy 2.42, CPU of Valhalla 316 s, MOTIS 67 s; own memory of Valhalla 1516 MB, threads 36, waited for a core: valhalla 36.1 s, motis 9.1 s, geocoder 14.8 s, transit 7.4 s; read again 7466 MB, disk waits 99699; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 main: cores busy 2.38, CPU of Valhalla 309 s, MOTIS 68 s; own memory of Valhalla 1408 MB, threads 37, waited for a core: valhalla 31.9 s, motis 9.2 s, geocoder 13.8 s, transit 7.5 s; read again 6992 MB, disk waits 92153; killed 0, restarts 0; errors none
- turn 2 zero: cores busy 2.51, CPU of Valhalla 325 s, MOTIS 72 s; own memory of Valhalla 1575 MB, threads 37, waited for a core: valhalla 38.0 s, motis 10.2 s, geocoder 15.7 s, transit 7.7 s; read again 6595 MB, disk waits 88599; killed 0, restarts 0; errors none
- turn 5 zero: cores busy 2.45, CPU of Valhalla 316 s, MOTIS 69 s; own memory of Valhalla 1528 MB, threads 37, waited for a core: valhalla 37.0 s, motis 9.7 s, geocoder 15.3 s, transit 7.6 s; read again 6097 MB, disk waits 86418; killed 0, restarts 0; errors none

### Whole turns

- turn 1 main: most own memory 1516 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 6 main: most own memory 1408 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 2 zero: most own memory 1575 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 5 zero: most own memory 1528 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
