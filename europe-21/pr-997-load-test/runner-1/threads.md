`*` starts the second thread. Milliseconds, main → #997, pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### normal

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 11 → 12 | 68 → 72 | 189 → 208 | 885 → 944 | 68 / 69 | 77 / 71 | 1.01 |
| trips, all | 522 / 522 | 234 → 226 | 875 → 933 | 1,246 → 1,260 | 1,917 → 1,741 | 890 / 855 | 845 / 946 | 1.01 |
| trips in a city | 306 / 306 | 192 → 196 | 494 → 550 | 988 → 994 | 1,340 → 1,241 | 490 / 508 | 568 / 550 | 1.00 |
| trips 30-300 km | 174 / 174 | 373 → 386 | 875 → 946 | 1,160 → 1,178 | 1,179 → 1,262 | 854 / 875 | 845 / 952 | 1.02 |
| departures | 524 / 524 | 5.8 → 6.0 | 39 → 34 | 80 → 92 | 135 → 222 | 38 / 39 | 34 / 33 | 1.04 |
| car < 30 km, now | 68 / 68 | 33 → 28 | 91 → 93 | 1,259 → 1,327 | 1,259 → 1,327 | 96 / 91 | 93 / 93 | 0.99 |
| car < 30 km, no time * | 72 / 72 | 67 → 62 | 160 → 142 | 209 → 230 | 209 → 230 | 152 / 173 | 142 / 151 | 0.93 |
| car 30-150 km, now | 16 / 16 | 60 → 64 | 150 → 157 | 150 → 157 | 150 → 157 | 126 / 150 | 157 / 145 | 1.00 |
| car 30-150 km, no time * | 30 / 30 | 157 → 124 | 286 → 252 | 333 → 289 | 333 → 289 | 274 / 333 | 289 / 252 | 0.83 |
| car 150-500 km, now | 22 / 22 | 82 → 88 | 155 → 214 | 163 → 272 | 163 → 272 | 163 / 155 | 171 / 272 | 1.06 |
| car 150-500 km, no time * | 14 / 14 | 172 → 143 | 319 → 292 | 319 → 292 | 319 → 292 | 295 / 319 | 284 / 292 | 0.80 |
| car 500-1000 km * | 116 / 116 | 426 → 334 | 1,023 → 694 | 2,256 → 2,271 | 2,787 → 2,551 | 1,014 / 1,053 | 690 / 768 | 0.77 |
| car over 1000 km | 36 / 36 | 660 → 673 | 1,837 → 1,543 | 1,892 → 1,675 | 1,892 → 1,675 | 1,837 / 1,892 | 1,543 / 1,675 | 0.98 |
| bike | 104 / 104 | 94 → 94 | 242 → 237 | 304 → 284 | 388 → 296 | 245 / 242 | 245 / 237 | 1.00 |
| walk | 58 / 58 | 20 → 21 | 50 → 70 | 110 → 98 | 110 → 98 | 47 / 50 | 64 / 70 | 1.04 |
| lanes, speed limits | 182 / 182 | 11 → 11 | 110 → 121 | 271 → 296 | 474 → 322 | 152 / 110 | 121 / 133 | 1.07 |
| traffic match | 2138 / 2138 | 6.9 → 7.3 | 21 → 23 | 42 → 43 | 116 → 101 | 20 / 22 | 23 / 23 | 1.05 |
| map tile | 3982 / 3982 | 1.7 → 1.8 | 4.3 → 4.2 | 7.0 → 7.0 | 61 → 23 | 4.0 / 4.6 | 4.2 / 4.3 | 1.04 |

- turn 1 new: cores busy 1.23, CPU of Valhalla 99 s, MOTIS 55 s; own memory of Valhalla 1189 MB, threads 37, waited for a core: valhalla 5.8 s, motis 2.4 s, geocoder 2.7 s, transit 3.6 s; read again 700 MB, disk waits 20245; killed 0, restarts 0; errors none
- turn 4 new: cores busy 1.24, CPU of Valhalla 102 s, MOTIS 54 s; own memory of Valhalla 1273 MB, threads 37, waited for a core: valhalla 6.2 s, motis 2.6 s, geocoder 2.7 s, transit 3.5 s; read again 704 MB, disk waits 20359; killed 0, restarts 0; errors none
- turn 2 main: cores busy 1.15, CPU of Valhalla 96 s, MOTIS 52 s; own memory of Valhalla 1210 MB, threads 38, waited for a core: valhalla 5.4 s, motis 2.5 s, geocoder 2.7 s, transit 3.5 s; read again 632 MB, disk waits 19858; killed 0, restarts 0; errors none
- turn 3 main: cores busy 1.20, CPU of Valhalla 98 s, MOTIS 56 s; own memory of Valhalla 1113 MB, threads 37, waited for a core: valhalla 5.6 s, motis 2.5 s, geocoder 2.8 s, transit 3.7 s; read again 636 MB, disk waits 19774; killed 0, restarts 0; errors none

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 3780 / 3780 | 13 → 13 | 95 → 101 | 199 → 210 | 658 → 770 | 92 / 100 | 101 / 102 | 1.00 |
| trips, all | 502 / 502 | 311 → 324 | 1,783 → 2,430 | 3,495 → 4,041 | 8,201 → 8,278 | 1,528 / 2,294 | 2,430 / 2,737 | 1.03 |
| trips in a city | 304 / 304 | 214 → 222 | 878 → 1,398 | 1,617 → 2,371 | 2,888 → 3,348 | 773 / 1,056 | 1,356 / 1,528 | 1.03 |
| trips 30-300 km | 162 / 162 | 482 → 496 | 2,294 → 3,725 | 4,319 → 4,423 | 4,566 → 5,198 | 1,583 / 2,715 | 3,622 / 3,725 | 1.03 |
| departures | 468 / 468 | 7.1 → 7.5 | 44 → 38 | 104 → 109 | 168 → 212 | 40 / 52 | 42 / 36 | 1.03 |
| car < 30 km, now | 236 / 236 | 57 → 53 | 283 → 536 | 1,210 → 2,511 | 4,171 → 4,376 | 283 / 476 | 461 / 678 | 1.03 |
| car < 30 km, no time * | 238 / 238 | 84 → 79 | 469 → 704 | 666 → 1,337 | 1,490 → 1,466 | 457 / 519 | 714 / 698 | 0.91 |
| car 30-150 km, now | 108 / 108 | 78 → 85 | 876 → 1,210 | 1,650 → 1,657 | 1,677 → 1,716 | 876 / 1,253 | 1,210 / 1,498 | 1.04 |
| car 30-150 km, no time * | 90 / 90 | 181 → 161 | 817 → 729 | 1,399 → 2,457 | 1,399 → 2,457 | 670 / 817 | 729 / 627 | 0.90 |
| car 150-500 km, now | 80 / 80 | 101 → 123 | 534 → 663 | 1,051 → 968 | 1,051 → 968 | 529 / 635 | 663 / 660 | 1.09 |
| car 150-500 km, no time * | 80 / 80 | 267 → 210 | 997 → 906 | 1,958 → 2,212 | 1,958 → 2,212 | 767 / 997 | 906 / 831 | 0.84 |
| car 500-1000 km * | 414 / 414 | 652 → 550 | 2,580 → 2,719 | 4,176 → 4,811 | 5,099 → 6,682 | 2,277 / 2,822 | 2,350 / 2,719 | 0.86 |
| car over 1000 km | 118 / 118 | 943 → 994 | 2,166 → 2,520 | 2,635 → 2,884 | 3,130 → 2,922 | 2,284 / 2,166 | 2,386 / 2,529 | 1.00 |
| bike | 308 / 308 | 117 → 122 | 555 → 607 | 1,085 → 1,584 | 1,452 → 2,296 | 642 / 555 | 653 / 607 | 1.03 |
| walk | 316 / 316 | 30 → 28 | 140 → 227 | 662 → 791 | 1,842 → 1,140 | 118 / 178 | 235 / 227 | 1.00 |
| lanes, speed limits | 902 / 902 | 17 → 18 | 251 → 437 | 903 → 1,263 | 3,080 → 1,875 | 221 / 330 | 381 / 499 | 1.06 |
| traffic match | 8498 / 8498 | 9.3 → 9.6 | 111 → 262 | 1,008 → 1,252 | 2,773 → 2,978 | 105 / 113 | 264 / 242 | 1.04 |
| map tile | 16108 / 16108 | 1.7 → 1.7 | 6.0 → 5.9 | 12 → 13 | 46 → 50 | 5.8 / 6.1 | 5.8 / 6.0 | 0.98 |

- turn 1 new: cores busy 2.45, CPU of Valhalla 300 s, MOTIS 60 s; own memory of Valhalla 1730 MB, threads 40, waited for a core: valhalla 44.4 s, motis 10.6 s, geocoder 12.9 s, transit 7.5 s; read again 7418 MB, disk waits 71233; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 4 new: cores busy 2.50, CPU of Valhalla 305 s, MOTIS 61 s; own memory of Valhalla 1816 MB, threads 40, waited for a core: valhalla 45.2 s, motis 10.2 s, geocoder 13.5 s, transit 7.5 s; read again 7749 MB, disk waits 75007; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 2 main: cores busy 2.36, CPU of Valhalla 290 s, MOTIS 60 s; own memory of Valhalla 1429 MB, threads 38, waited for a core: valhalla 33.3 s, motis 8.7 s, geocoder 12.5 s, transit 6.8 s; read again 6874 MB, disk waits 69444; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 3 main: cores busy 2.46, CPU of Valhalla 301 s, MOTIS 62 s; own memory of Valhalla 1418 MB, threads 38, waited for a core: valhalla 38.9 s, motis 10.0 s, geocoder 13.7 s, transit 7.3 s; read again 7073 MB, disk waits 72971; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 1 long car route at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 768 / 768 | 13 → 14 | 58 → 71 | 187 → 200 | 593 → 1,052 | 58 / 56 | 67 / 75 | 1.06 |
| trips, all | 374 / 374 | 246 → 284 | 1,039 → 1,101 | 1,553 → 1,682 | 2,577 → 2,364 | 1,053 / 1,028 | 1,108 / 1,096 | 1.11 |
| trips in a city | 218 / 218 | 206 → 247 | 687 → 787 | 1,139 → 1,183 | 1,256 → 1,250 | 687 / 625 | 752 / 787 | 1.10 |
| trips 30-300 km | 126 / 126 | 404 → 442 | 995 → 1,022 | 1,134 → 1,241 | 1,174 → 1,593 | 995 / 972 | 1,022 / 1,101 | 1.10 |
| departures | 342 / 342 | 6.0 → 7.2 | 27 → 36 | 99 → 84 | 248 → 232 | 24 / 30 | 32 / 38 | 1.20 |
| car < 30 km, now | 42 / 42 | 33 → 39 | 196 → 348 | 404 → 488 | 404 → 488 | 147 / 196 | 348 / 211 | 1.06 |
| car < 30 km, no time * | 58 / 58 | 94 → 104 | 234 → 458 | 241 → 588 | 241 → 588 | 234 / 231 | 458 / 240 | 1.02 |
| car 30-150 km, now | 20 / 20 | 44 → 54 | 385 → 436 | 454 → 451 | 454 → 451 | 454 / 385 | 436 / 451 | 1.10 |
| car 30-150 km, no time * | 16 / 16 | 181 → 162 | 330 → 639 | 330 → 639 | 330 → 639 | 330 / 235 | 639 / 448 | 1.05 |
| car 150-500 km, now | 10 / 10 | 165 → 183 | 295 → 353 | 295 → 353 | 295 → 353 | 295 / 276 | 353 / 282 | 1.02 |
| car 150-500 km, no time * | 10 / 10 | 230 → 185 | 325 → 294 | 325 → 294 | 325 → 294 | 301 / 325 | 249 / 294 | 0.80 |
| car 500-1000 km * | 66 / 66 | 433 → 415 | 1,075 → 894 | 1,418 → 1,483 | 1,418 → 1,483 | 1,075 / 1,106 | 907 / 894 | 0.86 |
| car over 1000 km | 26 / 26 | 736 → 745 | 2,476 → 2,861 | 2,655 → 3,207 | 2,655 → 3,207 | 2,655 / 2,476 | 2,861 / 3,207 | 1.08 |
| always running * | 799 / 990 | 375 → 296 | 945 → 758 | 1,226 → 1,263 | 1,545 → 1,680 | 945 / 918 | 696 / 777 | 0.83 |
| bike | 74 / 74 | 82 → 100 | 190 → 217 | 242 → 247 | 242 → 247 | 197 / 190 | 241 / 215 | 1.12 |
| walk | 30 / 30 | 34 → 45 | 247 → 309 | 312 → 376 | 312 → 376 | 247 / 312 | 169 / 376 | 1.17 |
| lanes, speed limits | 198 / 198 | 14 → 15 | 99 → 122 | 405 → 412 | 431 → 545 | 105 / 99 | 122 / 134 | 1.10 |
| traffic match | 1598 / 1598 | 8.1 → 9.4 | 26 → 30 | 48 → 50 | 109 → 99 | 26 / 27 | 30 / 31 | 1.14 |
| map tile | 3044 / 3044 | 1.8 → 2.1 | 5.5 → 5.8 | 9.2 → 10 | 32 → 28 | 5.3 / 5.7 | 6.0 / 5.7 | 1.13 |

- turn 1 new: cores busy 2.62, CPU of Valhalla 283 s, MOTIS 44 s; own memory of Valhalla 1569 MB, threads 38, waited for a core: valhalla 13.7 s, motis 4.5 s, geocoder 2.9 s, transit 5.1 s; read again 3610 MB, disk waits 24131; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 4 new: cores busy 2.64, CPU of Valhalla 284 s, MOTIS 45 s; own memory of Valhalla 1504 MB, threads 38, waited for a core: valhalla 14.3 s, motis 4.6 s, geocoder 3.4 s, transit 5.3 s; read again 3970 MB, disk waits 26147; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 2 main: cores busy 2.24, CPU of Valhalla 232 s, MOTIS 43 s; own memory of Valhalla 1312 MB, threads 37, waited for a core: valhalla 8.0 s, motis 3.5 s, geocoder 2.7 s, transit 4.3 s; read again 3230 MB, disk waits 23641; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 3 main: cores busy 2.26, CPU of Valhalla 232 s, MOTIS 44 s; own memory of Valhalla 1391 MB, threads 37, waited for a core: valhalla 8.4 s, motis 3.7 s, geocoder 2.6 s, transit 4.4 s; read again 3488 MB, disk waits 26202; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 3 long car routes at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 20 → 19 | 113 → 107 | 310 → 242 | 803 → 605 | 108 / 120 | 112 / 106 | 0.95 |
| trips, all | 522 / 522 | 384 → 431 | 1,566 → 1,752 | 2,831 → 2,874 | 6,716 → 7,699 | 1,442 / 1,590 | 1,732 / 1,813 | 1.09 |
| trips in a city | 304 / 304 | 322 → 347 | 829 → 968 | 1,314 → 2,159 | 1,969 → 2,424 | 841 / 823 | 921 / 1,048 | 1.11 |
| trips 30-300 km | 174 / 174 | 604 → 663 | 1,574 → 1,715 | 2,103 → 2,302 | 2,212 → 2,504 | 1,444 / 1,590 | 1,584 / 1,813 | 1.07 |
| departures | 524 / 524 | 9.5 → 9.2 | 42 → 45 | 143 → 160 | 382 → 318 | 32 / 48 | 45 / 45 | 0.97 |
| car < 30 km, now | 72 / 72 | 85 → 81 | 198 → 369 | 318 → 682 | 318 → 682 | 185 / 268 | 325 / 412 | 1.22 |
| car < 30 km, no time * | 72 / 72 | 134 → 214 | 435 → 608 | 489 → 703 | 489 → 703 | 290 / 469 | 552 / 697 | 1.34 |
| car 30-150 km, now | 20 / 20 | 114 → 192 | 301 → 591 | 309 → 630 | 309 → 630 | 301 / 309 | 630 / 591 | 1.41 |
| car 30-150 km, no time * | 30 / 30 | 266 → 456 | 882 → 905 | 978 → 1,457 | 978 → 1,457 | 882 / 978 | 905 / 1,457 | 1.20 |
| car 150-500 km, now | 22 / 22 | 146 → 211 | 410 → 522 | 587 → 818 | 587 → 818 | 410 / 587 | 496 / 818 | 1.27 |
| car 150-500 km, no time * | 14 / 14 | 377 → 403 | 1,176 → 1,473 | 1,176 → 1,473 | 1,176 → 1,473 | 1,176 / 728 | 1,473 / 1,228 | 1.09 |
| car 500-1000 km * | 112 / 112 | 781 → 946 | 2,188 → 2,252 | 3,050 → 3,146 | 3,664 → 3,178 | 2,137 / 2,392 | 2,032 / 2,252 | 1.10 |
| car over 1000 km | 40 / 40 | 1,349 → 1,812 | 2,820 → 3,682 | 3,765 → 4,154 | 3,765 → 4,154 | 2,820 / 2,344 | 3,682 / 3,567 | 1.26 |
| always running * | 2146 / 2153 | 541 → 547 | 1,457 → 1,471 | 2,158 → 2,129 | 3,730 → 4,486 | 1,442 / 1,479 | 1,374 / 1,503 | 1.44 |
| bike | 98 / 98 | 227 → 290 | 662 → 1,001 | 954 → 1,194 | 954 → 1,194 | 659 / 662 | 1,025 / 974 | 1.33 |
| walk | 50 / 50 | 44 → 65 | 125 → 229 | 150 → 276 | 150 → 276 | 125 / 124 | 213 / 268 | 1.40 |
| lanes, speed limits | 186 / 186 | 26 → 37 | 262 → 359 | 365 → 633 | 391 → 682 | 286 / 232 | 391 / 356 | 1.22 |
| traffic match | 2138 / 2138 | 16 → 21 | 83 → 179 | 275 → 564 | 721 → 1,625 | 86 / 81 | 132 / 247 | 1.28 |
| map tile | 3982 / 3982 | 2.8 → 2.5 | 6.8 → 7.0 | 12 → 12 | 34 → 118 | 6.6 / 7.1 | 7.0 / 7.1 | 0.95 |

- turn 1 new: cores busy 3.92, CPU of Valhalla 660 s, MOTIS 64 s; own memory of Valhalla 1768 MB, threads 39, waited for a core: valhalla 108.8 s, motis 16.7 s, geocoder 6.1 s, transit 10.5 s; read again 4313 MB, disk waits 17498; killed 0, restarts 0; errors none
- turn 4 new: cores busy 3.90, CPU of Valhalla 649 s, MOTIS 66 s; own memory of Valhalla 1765 MB, threads 40, waited for a core: valhalla 109.1 s, motis 16.3 s, geocoder 6.0 s, transit 10.9 s; read again 3744 MB, disk waits 19564; killed 0, restarts 0; errors none
- turn 2 main: cores busy 3.80, CPU of Valhalla 638 s, MOTIS 65 s; own memory of Valhalla 1478 MB, threads 37, waited for a core: valhalla 66.8 s, motis 15.2 s, geocoder 6.2 s, transit 10.4 s; read again 3438 MB, disk waits 16424; killed 0, restarts 0; errors none
- turn 3 main: cores busy 3.81, CPU of Valhalla 637 s, MOTIS 64 s; own memory of Valhalla 1654 MB, threads 38, waited for a core: valhalla 67.0 s, motis 14.3 s, geocoder 6.3 s, transit 10.2 s; read again 3679 MB, disk waits 15820; killed 0, restarts 0; errors none

### Whole turns

- turn 1 new: most own memory 1768 MB, most of the container 9216 MB, most threads 40; killed by the kernel: nothing
- turn 4 new: most own memory 1816 MB, most of the container 9216 MB, most threads 40; killed by the kernel: nothing
- turn 2 main: most own memory 1478 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 3 main: most own memory 1654 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
