## one
`*` starts the second thread. Milliseconds, main → #997 (one), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### normal

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 9.4 → 9.3 | 53 → 52 | 122 → 133 | 453 → 466 | 54 / 52 | 52 / 52 | 1.00 |
| trips, all | 522 / 522 | 198 → 202 | 756 → 771 | 1,086 → 1,103 | 1,625 → 1,725 | 756 / 756 | 798 / 733 | 1.01 |
| trips in a city | 306 / 306 | 170 → 168 | 445 → 455 | 850 → 920 | 1,039 → 1,103 | 481 / 418 | 455 / 458 | 1.01 |
| trips 30-300 km | 174 / 174 | 320 → 337 | 784 → 771 | 966 → 986 | 1,040 → 1,103 | 808 / 771 | 798 / 733 | 1.02 |
| departures | 524 / 524 | 4.9 → 5.0 | 26 → 27 | 78 → 67 | 191 → 167 | 26 / 24 | 25 / 27 | 1.01 |
| car < 30 km, now | 68 / 68 | 26 → 27 | 61 → 75 | 708 → 745 | 708 → 745 | 83 / 59 | 75 / 77 | 0.97 |
| car < 30 km, no time * | 72 / 72 | 59 → 52 | 107 → 137 | 188 → 167 | 188 → 167 | 107 / 112 | 137 / 138 | 0.88 |
| car 30-150 km, now | 16 / 16 | 45 → 47 | 114 → 131 | 114 → 131 | 114 → 131 | 102 / 114 | 126 / 131 | 0.97 |
| car 30-150 km, no time * | 30 / 30 | 126 → 105 | 262 → 379 | 271 → 447 | 271 → 447 | 271 / 262 | 447 / 379 | 0.85 |
| car 150-500 km, now | 22 / 22 | 71 → 73 | 137 → 179 | 148 → 195 | 148 → 195 | 148 / 137 | 195 / 179 | 1.03 |
| car 150-500 km, no time * | 14 / 14 | 151 → 122 | 267 → 232 | 267 → 232 | 267 → 232 | 261 / 267 | 232 / 205 | 0.85 |
| car 500-1000 km * | 116 / 116 | 345 → 298 | 839 → 583 | 1,757 → 1,841 | 1,788 → 2,149 | 888 / 816 | 617 / 583 | 0.79 |
| car over 1000 km | 36 / 36 | 529 → 534 | 1,137 → 1,122 | 1,303 → 1,172 | 1,303 → 1,172 | 1,303 / 1,137 | 1,172 / 1,122 | 0.96 |
| bike | 104 / 104 | 75 → 71 | 189 → 171 | 213 → 207 | 224 → 219 | 196 / 189 | 192 / 167 | 0.98 |
| walk | 58 / 58 | 16 → 18 | 47 → 56 | 88 → 82 | 88 → 82 | 47 / 41 | 36 / 56 | 1.03 |
| lanes, speed limits | 182 / 182 | 9.3 → 9.1 | 111 → 108 | 304 → 261 | 328 → 281 | 111 / 127 | 112 / 108 | 0.98 |
| traffic match | 2138 / 2138 | 6.0 → 6.1 | 17 → 18 | 29 → 33 | 77 → 81 | 17 / 16 | 19 / 17 | 1.01 |
| map tile | 3982 / 3982 | 1.4 → 1.4 | 3.5 → 3.4 | 6.1 → 6.1 | 15 → 14 | 3.8 / 3.3 | 3.4 / 3.3 | 1.00 |

- turn 1 one: cores busy 1.10, CPU of Valhalla 88 s, MOTIS 49 s; own memory of Valhalla 1223 MB, threads 37, waited for a core: valhalla 4.8 s, motis 2.1 s, geocoder 2.6 s, transit 3.2 s; read again 828 MB, disk waits 20184; killed 0, restarts 0; errors none
- turn 6 one: cores busy 1.06, CPU of Valhalla 85 s, MOTIS 47 s; own memory of Valhalla 1273 MB, threads 37, waited for a core: valhalla 4.5 s, motis 2.0 s, geocoder 2.5 s, transit 3.1 s; read again 729 MB, disk waits 19986; killed 0, restarts 0; errors none
- turn 2 main: cores busy 1.06, CPU of Valhalla 86 s, MOTIS 49 s; own memory of Valhalla 1108 MB, threads 37, waited for a core: valhalla 4.5 s, motis 2.0 s, geocoder 2.4 s, transit 3.1 s; read again 711 MB, disk waits 19396; killed 0, restarts 0; errors none
- turn 5 main: cores busy 1.02, CPU of Valhalla 83 s, MOTIS 48 s; own memory of Valhalla 1112 MB, threads 37, waited for a core: valhalla 4.1 s, motis 2.0 s, geocoder 2.3 s, transit 2.9 s; read again 714 MB, disk waits 19669; killed 0, restarts 0; errors none

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 3780 / 3780 | 9.6 → 9.5 | 67 → 70 | 145 → 151 | 668 → 736 | 67 / 67 | 70 / 68 | 1.02 |
| trips, all | 502 / 502 | 233 → 241 | 1,025 → 1,172 | 2,438 → 2,694 | 4,904 → 5,073 | 1,057 / 1,025 | 1,305 / 1,092 | 1.03 |
| trips in a city | 304 / 304 | 176 → 183 | 679 → 814 | 961 → 1,051 | 2,225 → 2,277 | 679 / 680 | 847 / 679 | 1.04 |
| trips 30-300 km | 162 / 162 | 380 → 392 | 1,306 → 1,360 | 2,596 → 2,786 | 2,806 → 2,862 | 1,319 / 1,048 | 1,360 / 1,092 | 1.03 |
| departures | 468 / 468 | 5.4 → 5.6 | 28 → 31 | 93 → 77 | 119 → 121 | 28 / 30 | 32 / 31 | 1.03 |
| car < 30 km, now | 236 / 236 | 38 → 36 | 198 → 269 | 1,180 → 554 | 2,522 → 2,884 | 228 / 160 | 292 / 182 | 1.00 |
| car < 30 km, no time * | 238 / 238 | 65 → 57 | 311 → 353 | 510 → 660 | 560 → 819 | 326 / 311 | 358 / 301 | 0.87 |
| car 30-150 km, now | 108 / 108 | 58 → 63 | 547 → 543 | 970 → 972 | 1,060 → 1,098 | 784 / 547 | 543 / 685 | 1.01 |
| car 30-150 km, no time * | 90 / 90 | 142 → 123 | 374 → 482 | 860 → 651 | 860 → 651 | 306 / 374 | 482 / 433 | 0.88 |
| car 150-500 km, now | 80 / 80 | 81 → 86 | 505 → 638 | 684 → 817 | 684 → 817 | 439 / 505 | 596 / 638 | 1.03 |
| car 150-500 km, no time * | 80 / 80 | 219 → 182 | 763 → 742 | 1,264 → 1,375 | 1,264 → 1,375 | 676 / 763 | 658 / 742 | 0.81 |
| car 500-1000 km * | 414 / 414 | 502 → 427 | 1,764 → 1,690 | 3,501 → 3,002 | 3,758 → 4,436 | 1,790 / 1,491 | 1,763 / 1,542 | 0.85 |
| car over 1000 km | 118 / 118 | 708 → 693 | 1,602 → 1,725 | 1,937 → 2,331 | 2,175 → 2,636 | 1,602 / 1,644 | 1,837 / 1,532 | 0.98 |
| bike | 308 / 308 | 79 → 78 | 350 → 305 | 880 → 783 | 1,084 → 1,011 | 322 / 367 | 302 / 334 | 0.98 |
| walk | 316 / 316 | 23 → 21 | 94 → 94 | 283 → 200 | 621 → 693 | 88 / 94 | 94 / 95 | 1.00 |
| lanes, speed limits | 902 / 902 | 12 → 13 | 148 → 169 | 544 → 647 | 843 → 960 | 155 / 137 | 198 / 163 | 1.04 |
| traffic match | 8498 / 8498 | 6.9 → 7.2 | 40 → 46 | 354 → 375 | 973 → 914 | 43 / 36 | 53 / 41 | 1.04 |
| map tile | 16108 / 16108 | 1.2 → 1.2 | 4.5 → 4.5 | 9.5 → 9.0 | 45 → 57 | 4.6 / 4.5 | 4.8 / 4.3 | 0.98 |

- turn 1 one: cores busy 2.21, CPU of Valhalla 266 s, MOTIS 54 s; own memory of Valhalla 1622 MB, threads 38, waited for a core: valhalla 28.9 s, motis 6.6 s, geocoder 10.5 s, transit 5.7 s; read again 7088 MB, disk waits 69848; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 one: cores busy 2.11, CPU of Valhalla 252 s, MOTIS 52 s; own memory of Valhalla 1600 MB, threads 37, waited for a core: valhalla 26.3 s, motis 5.9 s, geocoder 10.2 s, transit 5.3 s; read again 6808 MB, disk waits 68322; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 2 main: cores busy 2.13, CPU of Valhalla 259 s, MOTIS 54 s; own memory of Valhalla 1463 MB, threads 37, waited for a core: valhalla 24.3 s, motis 6.1 s, geocoder 10.1 s, transit 5.2 s; read again 6628 MB, disk waits 67132; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 5 main: cores busy 2.08, CPU of Valhalla 250 s, MOTIS 54 s; own memory of Valhalla 1451 MB, threads 37, waited for a core: valhalla 23.4 s, motis 6.0 s, geocoder 10.0 s, transit 5.4 s; read again 6663 MB, disk waits 68257; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 1 long car route at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 768 / 768 | 12 → 12 | 52 → 56 | 137 → 109 | 540 → 663 | 54 / 51 | 53 / 57 | 1.03 |
| trips, all | 374 / 374 | 210 → 228 | 876 → 897 | 1,402 → 1,584 | 2,190 → 2,188 | 881 / 844 | 882 / 897 | 1.09 |
| trips in a city | 218 / 218 | 173 → 196 | 671 → 572 | 885 → 1,019 | 999 → 1,127 | 644 / 671 | 540 / 623 | 1.10 |
| trips 30-300 km | 126 / 126 | 364 → 365 | 844 → 873 | 1,082 → 1,003 | 1,176 → 1,112 | 876 / 798 | 873 / 815 | 1.08 |
| departures | 342 / 342 | 5.2 → 6.2 | 27 → 27 | 77 → 98 | 90 → 354 | 30 / 25 | 23 / 31 | 1.12 |
| car < 30 km, now | 42 / 42 | 26 → 28 | 129 → 154 | 449 → 391 | 449 → 391 | 129 / 123 | 136 / 154 | 1.01 |
| car < 30 km, no time * | 58 / 58 | 87 → 85 | 270 → 248 | 316 → 333 | 316 → 333 | 270 / 182 | 227 / 264 | 1.01 |
| car 30-150 km, now | 20 / 20 | 43 → 46 | 298 → 296 | 299 → 328 | 299 → 328 | 298 / 299 | 328 / 296 | 1.12 |
| car 30-150 km, no time * | 16 / 16 | 129 → 158 | 396 → 359 | 396 → 359 | 396 → 359 | 396 / 182 | 359 / 268 | 1.16 |
| car 150-500 km, now | 10 / 10 | 127 → 154 | 245 → 274 | 245 → 274 | 245 → 274 | 208 / 245 | 231 / 274 | 1.04 |
| car 150-500 km, no time * | 10 / 10 | 154 → 165 | 285 → 456 | 285 → 456 | 285 → 456 | 285 / 275 | 327 / 456 | 1.07 |
| car 500-1000 km * | 66 / 66 | 401 → 376 | 914 → 741 | 1,327 → 1,379 | 1,327 → 1,379 | 1,071 / 914 | 826 / 741 | 0.95 |
| car over 1000 km | 26 / 26 | 612 → 620 | 1,749 → 1,797 | 2,074 → 1,824 | 2,074 → 1,824 | 2,074 / 1,749 | 1,797 / 1,824 | 1.04 |
| always running * | 924 / 1146 | 330 → 259 | 803 → 629 | 1,039 → 1,026 | 1,204 → 1,461 | 809 / 800 | 615 / 652 | 1.05 |
| bike | 74 / 74 | 66 → 74 | 150 → 173 | 204 → 212 | 204 → 212 | 203 / 150 | 147 / 188 | 1.10 |
| walk | 30 / 30 | 27 → 32 | 126 → 198 | 224 → 200 | 224 → 200 | 224 / 126 | 198 / 200 | 1.10 |
| lanes, speed limits | 198 / 198 | 11 → 12 | 74 → 117 | 363 → 397 | 365 → 411 | 74 / 79 | 117 / 144 | 1.12 |
| traffic match | 1598 / 1598 | 6.9 → 7.8 | 23 → 26 | 44 → 40 | 81 → 61 | 24 / 23 | 24 / 26 | 1.09 |
| map tile | 3044 / 3044 | 1.4 → 1.6 | 4.3 → 4.7 | 7.5 → 8.8 | 22 → 49 | 4.6 / 4.0 | 4.3 / 4.9 | 1.10 |

- turn 1 one: cores busy 2.48, CPU of Valhalla 281 s, MOTIS 38 s; own memory of Valhalla 1460 MB, threads 38, waited for a core: valhalla 9.8 s, motis 3.3 s, geocoder 2.8 s, transit 4.4 s; read again 3692 MB, disk waits 24965; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 one: cores busy 2.52, CPU of Valhalla 281 s, MOTIS 39 s; own memory of Valhalla 1418 MB, threads 32, waited for a core: valhalla 10.1 s, motis 3.8 s, geocoder 2.5 s, transit 4.6 s; read again 3739 MB, disk waits 24874; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 2 main: cores busy 2.16, CPU of Valhalla 230 s, MOTIS 39 s; own memory of Valhalla 1381 MB, threads 31, waited for a core: valhalla 7.3 s, motis 3.0 s, geocoder 2.5 s, transit 4.2 s; read again 3215 MB, disk waits 22788; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 5 main: cores busy 2.10, CPU of Valhalla 229 s, MOTIS 37 s; own memory of Valhalla 1391 MB, threads 37, waited for a core: valhalla 5.9 s, motis 2.6 s, geocoder 2.5 s, transit 3.7 s; read again 3374 MB, disk waits 24242; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 3 long car routes at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 18 → 16 | 94 → 99 | 235 → 229 | 473 → 514 | 98 / 90 | 99 / 100 | 0.99 |
| trips, all | 522 / 522 | 351 → 366 | 1,348 → 1,402 | 2,570 → 2,509 | 6,367 → 7,055 | 1,375 / 1,169 | 1,363 / 1,426 | 1.06 |
| trips in a city | 304 / 304 | 291 → 313 | 777 → 791 | 1,400 → 1,649 | 1,906 → 2,005 | 795 / 746 | 791 / 813 | 1.06 |
| trips 30-300 km | 174 / 174 | 541 → 540 | 1,306 → 1,376 | 1,624 → 1,849 | 1,670 → 1,965 | 1,373 / 1,169 | 1,336 / 1,426 | 1.05 |
| departures | 524 / 524 | 8.5 → 8.5 | 36 → 42 | 99 → 118 | 184 → 453 | 34 / 36 | 42 / 43 | 1.05 |
| car < 30 km, now | 72 / 72 | 74 → 70 | 169 → 256 | 401 → 450 | 401 → 450 | 169 / 290 | 355 / 203 | 1.07 |
| car < 30 km, no time * | 72 / 72 | 103 → 138 | 316 → 338 | 356 → 573 | 356 → 573 | 316 / 344 | 319 / 397 | 1.27 |
| car 30-150 km, now | 20 / 20 | 128 → 137 | 217 → 249 | 247 → 261 | 247 → 261 | 247 / 217 | 261 / 249 | 1.09 |
| car 30-150 km, no time * | 30 / 30 | 260 → 268 | 632 → 570 | 641 → 597 | 641 → 597 | 632 / 641 | 566 / 597 | 1.05 |
| car 150-500 km, now | 22 / 22 | 114 → 145 | 282 → 310 | 344 → 450 | 344 → 450 | 282 / 344 | 450 / 310 | 1.08 |
| car 150-500 km, no time * | 14 / 14 | 268 → 275 | 969 → 784 | 969 → 784 | 969 → 784 | 957 / 969 | 506 / 784 | 1.05 |
| car 500-1000 km * | 112 / 112 | 770 → 813 | 2,026 → 2,127 | 2,479 → 2,504 | 3,169 → 3,722 | 2,176 / 1,887 | 1,928 / 2,275 | 1.06 |
| car over 1000 km | 40 / 40 | 1,277 → 1,469 | 2,403 → 2,544 | 3,263 → 3,200 | 3,263 → 3,200 | 2,403 / 2,216 | 2,299 / 3,041 | 1.13 |
| always running * | 2429 / 2498 | 480 → 474 | 1,300 → 1,285 | 1,768 → 1,870 | 3,100 → 4,299 | 1,344 / 1,225 | 1,221 / 1,328 | 0.87 |
| bike | 98 / 98 | 200 → 219 | 594 → 677 | 846 → 1,061 | 846 → 1,061 | 556 / 598 | 569 / 696 | 1.10 |
| walk | 50 / 50 | 40 → 40 | 150 → 121 | 436 → 385 | 436 → 385 | 110 / 150 | 119 / 121 | 1.00 |
| lanes, speed limits | 186 / 186 | 21 → 27 | 198 → 244 | 336 → 393 | 428 → 494 | 198 / 205 | 258 / 244 | 1.15 |
| traffic match | 2138 / 2138 | 14 → 16 | 59 → 83 | 176 → 303 | 748 → 745 | 60 / 55 | 81 / 88 | 1.19 |
| map tile | 3982 / 3982 | 2.2 → 2.2 | 6.0 → 6.1 | 11 → 10 | 34 → 24 | 6.2 / 5.9 | 6.0 / 6.2 | 1.00 |

- turn 1 one: cores busy 3.88, CPU of Valhalla 669 s, MOTIS 57 s; own memory of Valhalla 1662 MB, threads 39, waited for a core: valhalla 82.2 s, motis 14.8 s, geocoder 5.6 s, transit 9.7 s; read again 4610 MB, disk waits 17894; killed 0, restarts 0; errors none
- turn 6 one: cores busy 3.90, CPU of Valhalla 664 s, MOTIS 59 s; own memory of Valhalla 1658 MB, threads 38, waited for a core: valhalla 86.1 s, motis 14.8 s, geocoder 5.8 s, transit 10.0 s; read again 4061 MB, disk waits 17331; killed 0, restarts 0; errors none
- turn 2 main: cores busy 3.78, CPU of Valhalla 648 s, MOTIS 60 s; own memory of Valhalla 1465 MB, threads 37, waited for a core: valhalla 61.7 s, motis 13.5 s, geocoder 5.7 s, transit 10.1 s; read again 3805 MB, disk waits 16231; killed 0, restarts 0; errors none
- turn 5 main: cores busy 3.76, CPU of Valhalla 652 s, MOTIS 58 s; own memory of Valhalla 1502 MB, threads 37, waited for a core: valhalla 58.2 s, motis 12.8 s, geocoder 5.4 s, transit 9.1 s; read again 3619 MB, disk waits 17040; killed 0, restarts 0; errors none

### Whole turns

- turn 1 one: most own memory 1662 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 6 one: most own memory 1658 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 2 main: most own memory 1465 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 5 main: most own memory 1502 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
## two
`*` starts the second thread. Milliseconds, main → #997 (two), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### normal

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 9.4 → 9.4 | 53 → 56 | 122 → 127 | 453 → 441 | 54 / 52 | 57 / 56 | 1.00 |
| trips, all | 522 / 522 | 198 → 200 | 756 → 753 | 1,086 → 1,159 | 1,625 → 1,556 | 756 / 756 | 748 / 753 | 1.00 |
| trips in a city | 306 / 306 | 170 → 167 | 445 → 434 | 850 → 881 | 1,039 → 1,050 | 481 / 418 | 455 / 434 | 1.01 |
| trips 30-300 km | 174 / 174 | 320 → 351 | 784 → 829 | 966 → 1,000 | 1,040 → 1,000 | 808 / 771 | 814 / 836 | 1.00 |
| departures | 524 / 524 | 4.9 → 4.9 | 26 → 31 | 78 → 68 | 191 → 187 | 26 / 24 | 31 / 29 | 0.99 |
| car < 30 km, now | 68 / 68 | 26 → 28 | 61 → 79 | 708 → 760 | 708 → 760 | 83 / 59 | 79 / 83 | 1.01 |
| car < 30 km, no time * | 72 / 72 | 59 → 53 | 107 → 110 | 188 → 162 | 188 → 162 | 107 / 112 | 149 / 106 | 0.89 |
| car 30-150 km, now | 16 / 16 | 45 → 57 | 114 → 121 | 114 → 121 | 114 → 121 | 102 / 114 | 121 / 109 | 1.05 |
| car 30-150 km, no time * | 30 / 30 | 126 → 98 | 262 → 227 | 271 → 322 | 271 → 322 | 271 / 262 | 322 / 227 | 0.89 |
| car 150-500 km, now | 22 / 22 | 71 → 74 | 137 → 131 | 148 → 167 | 148 → 167 | 148 / 137 | 131 / 167 | 1.03 |
| car 150-500 km, no time * | 14 / 14 | 151 → 136 | 267 → 215 | 267 → 215 | 267 → 215 | 261 / 267 | 193 / 215 | 0.81 |
| car 500-1000 km * | 116 / 116 | 345 → 291 | 839 → 618 | 1,757 → 1,871 | 1,788 → 1,916 | 888 / 816 | 738 / 618 | 0.80 |
| car over 1000 km | 36 / 36 | 529 → 546 | 1,137 → 1,163 | 1,303 → 1,187 | 1,303 → 1,187 | 1,303 / 1,137 | 1,163 / 1,187 | 0.95 |
| bike | 104 / 104 | 75 → 71 | 189 → 183 | 213 → 226 | 224 → 228 | 196 / 189 | 192 / 180 | 0.97 |
| walk | 58 / 58 | 16 → 18 | 47 → 53 | 88 → 86 | 88 → 86 | 47 / 41 | 33 / 53 | 1.03 |
| lanes, speed limits | 182 / 182 | 9.3 → 9.3 | 111 → 114 | 304 → 303 | 328 → 338 | 111 / 127 | 114 / 124 | 0.99 |
| traffic match | 2138 / 2138 | 6.0 → 6.2 | 17 → 18 | 29 → 33 | 77 → 91 | 17 / 16 | 19 / 18 | 1.02 |
| map tile | 3982 / 3982 | 1.4 → 1.4 | 3.5 → 3.6 | 6.1 → 6.7 | 15 → 17 | 3.8 / 3.3 | 3.4 / 3.6 | 0.97 |

- turn 2 main: cores busy 1.06, CPU of Valhalla 86 s, MOTIS 49 s; own memory of Valhalla 1108 MB, threads 37, waited for a core: valhalla 4.5 s, motis 2.0 s, geocoder 2.4 s, transit 3.1 s; read again 711 MB, disk waits 19396; killed 0, restarts 0; errors none
- turn 5 main: cores busy 1.02, CPU of Valhalla 83 s, MOTIS 48 s; own memory of Valhalla 1112 MB, threads 37, waited for a core: valhalla 4.1 s, motis 2.0 s, geocoder 2.3 s, transit 2.9 s; read again 714 MB, disk waits 19669; killed 0, restarts 0; errors none
- turn 3 two: cores busy 1.08, CPU of Valhalla 87 s, MOTIS 48 s; own memory of Valhalla 1250 MB, threads 38, waited for a core: valhalla 4.9 s, motis 1.8 s, geocoder 2.6 s, transit 3.2 s; read again 788 MB, disk waits 20462; killed 0, restarts 0; errors none
- turn 4 two: cores busy 1.09, CPU of Valhalla 87 s, MOTIS 49 s; own memory of Valhalla 1246 MB, threads 36, waited for a core: valhalla 4.9 s, motis 2.2 s, geocoder 2.4 s, transit 3.3 s; read again 768 MB, disk waits 20241; killed 0, restarts 0; errors none

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 3780 / 3780 | 9.6 → 10 | 67 → 72 | 145 → 151 | 668 → 766 | 67 / 67 | 73 / 72 | 1.05 |
| trips, all | 502 / 502 | 233 → 243 | 1,025 → 1,251 | 2,438 → 2,756 | 4,904 → 5,164 | 1,057 / 1,025 | 1,251 / 1,313 | 1.05 |
| trips in a city | 304 / 304 | 176 → 181 | 679 → 719 | 961 → 1,106 | 2,225 → 2,426 | 679 / 680 | 668 / 742 | 1.05 |
| trips 30-300 km | 162 / 162 | 380 → 388 | 1,306 → 1,502 | 2,596 → 2,505 | 2,806 → 2,547 | 1,319 / 1,048 | 1,360 / 1,526 | 1.03 |
| departures | 468 / 468 | 5.4 → 5.7 | 28 → 28 | 93 → 62 | 119 → 102 | 28 / 30 | 28 / 28 | 1.02 |
| car < 30 km, now | 236 / 236 | 38 → 39 | 198 → 226 | 1,180 → 1,611 | 2,522 → 3,232 | 228 / 160 | 281 / 200 | 1.03 |
| car < 30 km, no time * | 238 / 238 | 65 → 61 | 311 → 443 | 510 → 800 | 560 → 890 | 326 / 311 | 435 / 587 | 0.91 |
| car 30-150 km, now | 108 / 108 | 58 → 62 | 547 → 605 | 970 → 904 | 1,060 → 1,105 | 784 / 547 | 860 / 605 | 1.05 |
| car 30-150 km, no time * | 90 / 90 | 142 → 121 | 374 → 408 | 860 → 951 | 860 → 951 | 306 / 374 | 483 / 350 | 0.91 |
| car 150-500 km, now | 80 / 80 | 81 → 81 | 505 → 570 | 684 → 922 | 684 → 922 | 439 / 505 | 570 / 539 | 1.00 |
| car 150-500 km, no time * | 80 / 80 | 219 → 175 | 763 → 697 | 1,264 → 1,131 | 1,264 → 1,131 | 676 / 763 | 697 / 646 | 0.82 |
| car 500-1000 km * | 414 / 414 | 502 → 414 | 1,764 → 1,711 | 3,501 → 3,592 | 3,758 → 4,789 | 1,790 / 1,491 | 1,661 / 1,748 | 0.87 |
| car over 1000 km | 118 / 118 | 708 → 725 | 1,602 → 1,901 | 1,937 → 2,458 | 2,175 → 2,739 | 1,602 / 1,644 | 1,967 / 1,901 | 1.02 |
| bike | 308 / 308 | 79 → 78 | 350 → 455 | 880 → 703 | 1,084 → 1,283 | 322 / 367 | 496 / 391 | 0.99 |
| walk | 316 / 316 | 23 → 24 | 94 → 96 | 283 → 591 | 621 → 707 | 88 / 94 | 98 / 96 | 1.07 |
| lanes, speed limits | 902 / 902 | 12 → 13 | 148 → 197 | 544 → 570 | 843 → 1,238 | 155 / 137 | 214 / 195 | 1.05 |
| traffic match | 8498 / 8498 | 6.9 → 7.3 | 40 → 61 | 354 → 488 | 973 → 1,578 | 43 / 36 | 58 / 64 | 1.06 |
| map tile | 16108 / 16108 | 1.2 → 1.2 | 4.5 → 4.7 | 9.5 → 9.2 | 45 → 34 | 4.6 / 4.5 | 4.8 / 4.6 | 0.98 |

- turn 2 main: cores busy 2.13, CPU of Valhalla 259 s, MOTIS 54 s; own memory of Valhalla 1463 MB, threads 37, waited for a core: valhalla 24.3 s, motis 6.1 s, geocoder 10.1 s, transit 5.2 s; read again 6628 MB, disk waits 67132; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 5 main: cores busy 2.08, CPU of Valhalla 250 s, MOTIS 54 s; own memory of Valhalla 1451 MB, threads 37, waited for a core: valhalla 23.4 s, motis 6.0 s, geocoder 10.0 s, transit 5.4 s; read again 6663 MB, disk waits 68257; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 3 two: cores busy 2.21, CPU of Valhalla 266 s, MOTIS 54 s; own memory of Valhalla 1653 MB, threads 37, waited for a core: valhalla 31.0 s, motis 6.7 s, geocoder 10.9 s, transit 5.9 s; read again 7160 MB, disk waits 72239; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 4 two: cores busy 2.16, CPU of Valhalla 259 s, MOTIS 54 s; own memory of Valhalla 1789 MB, threads 36, waited for a core: valhalla 29.7 s, motis 6.4 s, geocoder 10.6 s, transit 5.5 s; read again 7286 MB, disk waits 71971; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 1 long car route at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 768 / 768 | 12 → 12 | 52 → 54 | 137 → 127 | 540 → 446 | 54 / 51 | 55 / 54 | 1.01 |
| trips, all | 374 / 374 | 210 → 235 | 876 → 930 | 1,402 → 1,525 | 2,190 → 2,236 | 881 / 844 | 887 / 961 | 1.08 |
| trips in a city | 218 / 218 | 173 → 196 | 671 → 665 | 885 → 962 | 999 → 990 | 644 / 671 | 658 / 665 | 1.09 |
| trips 30-300 km | 126 / 126 | 364 → 387 | 844 → 915 | 1,082 → 1,185 | 1,176 → 1,281 | 876 / 798 | 887 / 924 | 1.09 |
| departures | 342 / 342 | 5.2 → 6.2 | 27 → 25 | 77 → 80 | 90 → 113 | 30 / 25 | 22 / 27 | 1.11 |
| car < 30 km, now | 42 / 42 | 26 → 27 | 129 → 215 | 449 → 486 | 449 → 486 | 129 / 123 | 178 / 215 | 1.06 |
| car < 30 km, no time * | 58 / 58 | 87 → 96 | 270 → 323 | 316 → 505 | 316 → 505 | 270 / 182 | 306 / 363 | 1.04 |
| car 30-150 km, now | 20 / 20 | 43 → 45 | 298 → 291 | 299 → 337 | 299 → 337 | 298 / 299 | 291 / 337 | 1.06 |
| car 30-150 km, no time * | 16 / 16 | 129 → 152 | 396 → 512 | 396 → 512 | 396 → 512 | 396 / 182 | 285 / 512 | 1.08 |
| car 150-500 km, now | 10 / 10 | 127 → 141 | 245 → 228 | 245 → 228 | 245 → 228 | 208 / 245 | 211 / 228 | 1.02 |
| car 150-500 km, no time * | 10 / 10 | 154 → 164 | 285 → 303 | 285 → 303 | 285 → 303 | 285 / 275 | 286 / 303 | 1.00 |
| car 500-1000 km * | 66 / 66 | 401 → 371 | 914 → 721 | 1,327 → 1,405 | 1,327 → 1,405 | 1,071 / 914 | 769 / 721 | 0.94 |
| car over 1000 km | 26 / 26 | 612 → 680 | 1,749 → 2,085 | 2,074 → 2,324 | 2,074 → 2,324 | 2,074 / 1,749 | 2,085 / 2,324 | 1.08 |
| always running * | 924 / 1149 | 330 → 262 | 803 → 594 | 1,039 → 997 | 1,204 → 1,179 | 809 / 800 | 593 / 614 | 0.84 |
| bike | 74 / 74 | 66 → 71 | 150 → 168 | 204 → 208 | 204 → 208 | 203 / 150 | 198 / 157 | 1.10 |
| walk | 30 / 30 | 27 → 34 | 126 → 240 | 224 → 265 | 224 → 265 | 224 / 126 | 240 / 265 | 1.30 |
| lanes, speed limits | 198 / 198 | 11 → 13 | 74 → 95 | 363 → 374 | 365 → 475 | 74 / 79 | 95 / 103 | 1.10 |
| traffic match | 1598 / 1598 | 6.9 → 7.6 | 23 → 26 | 44 → 42 | 81 → 70 | 24 / 23 | 26 / 26 | 1.09 |
| map tile | 3044 / 3044 | 1.4 → 1.6 | 4.3 → 4.8 | 7.5 → 8.1 | 22 → 25 | 4.6 / 4.0 | 4.8 / 4.8 | 1.09 |

- turn 2 main: cores busy 2.16, CPU of Valhalla 230 s, MOTIS 39 s; own memory of Valhalla 1381 MB, threads 31, waited for a core: valhalla 7.3 s, motis 3.0 s, geocoder 2.5 s, transit 4.2 s; read again 3215 MB, disk waits 22788; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 5 main: cores busy 2.10, CPU of Valhalla 229 s, MOTIS 37 s; own memory of Valhalla 1391 MB, threads 37, waited for a core: valhalla 5.9 s, motis 2.6 s, geocoder 2.5 s, transit 3.7 s; read again 3374 MB, disk waits 24242; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 3 two: cores busy 2.51, CPU of Valhalla 282 s, MOTIS 39 s; own memory of Valhalla 1551 MB, threads 38, waited for a core: valhalla 11.0 s, motis 3.8 s, geocoder 2.6 s, transit 4.5 s; read again 3633 MB, disk waits 24379; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 4 two: cores busy 2.53, CPU of Valhalla 283 s, MOTIS 40 s; own memory of Valhalla 1559 MB, threads 37, waited for a core: valhalla 10.7 s, motis 3.6 s, geocoder 2.8 s, transit 4.7 s; read again 3776 MB, disk waits 24885; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 3 long car routes at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 18 → 17 | 94 → 101 | 235 → 237 | 473 → 502 | 98 / 90 | 102 / 101 | 1.01 |
| trips, all | 522 / 522 | 351 → 363 | 1,348 → 1,418 | 2,570 → 2,502 | 6,367 → 6,499 | 1,375 / 1,169 | 1,411 / 1,418 | 1.05 |
| trips in a city | 304 / 304 | 291 → 320 | 777 → 809 | 1,400 → 1,418 | 1,906 → 1,976 | 795 / 746 | 764 / 841 | 1.06 |
| trips 30-300 km | 174 / 174 | 541 → 574 | 1,306 → 1,375 | 1,624 → 1,773 | 1,670 → 1,889 | 1,373 / 1,169 | 1,367 / 1,375 | 1.03 |
| departures | 524 / 524 | 8.5 → 8.2 | 36 → 45 | 99 → 115 | 184 → 246 | 34 / 36 | 42 / 48 | 0.96 |
| car < 30 km, now | 72 / 72 | 74 → 86 | 169 → 262 | 401 → 645 | 401 → 645 | 169 / 290 | 246 / 308 | 1.27 |
| car < 30 km, no time * | 72 / 72 | 103 → 145 | 316 → 422 | 356 → 668 | 356 → 668 | 316 / 344 | 449 / 387 | 1.25 |
| car 30-150 km, now | 20 / 20 | 128 → 157 | 217 → 382 | 247 → 409 | 247 → 409 | 247 / 217 | 295 / 409 | 1.40 |
| car 30-150 km, no time * | 30 / 30 | 260 → 367 | 632 → 760 | 641 → 930 | 641 → 930 | 632 / 641 | 930 / 675 | 1.38 |
| car 150-500 km, now | 22 / 22 | 114 → 161 | 282 → 406 | 344 → 606 | 344 → 606 | 282 / 344 | 606 / 348 | 1.43 |
| car 150-500 km, no time * | 14 / 14 | 268 → 336 | 969 → 961 | 969 → 961 | 969 → 961 | 957 / 969 | 961 / 649 | 1.30 |
| car 500-1000 km * | 112 / 112 | 770 → 788 | 2,026 → 1,784 | 2,479 → 2,446 | 3,169 → 3,380 | 2,176 / 1,887 | 2,277 / 1,630 | 1.05 |
| car over 1000 km | 40 / 40 | 1,277 → 1,470 | 2,403 → 2,938 | 3,263 → 3,212 | 3,263 → 3,212 | 2,403 / 2,216 | 2,984 / 2,913 | 1.17 |
| always running * | 2429 / 2477 | 480 → 481 | 1,300 → 1,255 | 1,768 → 1,849 | 3,100 → 2,760 | 1,344 / 1,225 | 1,287 / 1,236 | 0.95 |
| bike | 98 / 98 | 200 → 233 | 594 → 693 | 846 → 959 | 846 → 959 | 556 / 598 | 693 / 665 | 1.17 |
| walk | 50 / 50 | 40 → 47 | 150 → 120 | 436 → 144 | 436 → 144 | 110 / 150 | 121 / 112 | 1.11 |
| lanes, speed limits | 186 / 186 | 21 → 26 | 198 → 264 | 336 → 371 | 428 → 497 | 198 / 205 | 264 / 266 | 1.16 |
| traffic match | 2138 / 2138 | 14 → 18 | 59 → 95 | 176 → 270 | 748 → 699 | 60 / 55 | 98 / 93 | 1.21 |
| map tile | 3982 / 3982 | 2.2 → 2.0 | 6.0 → 6.0 | 11 → 11 | 34 → 33 | 6.2 / 5.9 | 6.0 / 6.0 | 0.92 |

- turn 2 main: cores busy 3.78, CPU of Valhalla 648 s, MOTIS 60 s; own memory of Valhalla 1465 MB, threads 37, waited for a core: valhalla 61.7 s, motis 13.5 s, geocoder 5.7 s, transit 10.1 s; read again 3805 MB, disk waits 16231; killed 0, restarts 0; errors none
- turn 5 main: cores busy 3.76, CPU of Valhalla 652 s, MOTIS 58 s; own memory of Valhalla 1502 MB, threads 37, waited for a core: valhalla 58.2 s, motis 12.8 s, geocoder 5.4 s, transit 9.1 s; read again 3619 MB, disk waits 17040; killed 0, restarts 0; errors none
- turn 3 two: cores busy 3.90, CPU of Valhalla 674 s, MOTIS 58 s; own memory of Valhalla 1708 MB, threads 39, waited for a core: valhalla 98.3 s, motis 13.8 s, geocoder 5.6 s, transit 10.0 s; read again 4267 MB, disk waits 18643; killed 0, restarts 0; errors none
- turn 4 two: cores busy 3.90, CPU of Valhalla 672 s, MOTIS 58 s; own memory of Valhalla 1770 MB, threads 39, waited for a core: valhalla 98.1 s, motis 14.3 s, geocoder 5.9 s, transit 9.5 s; read again 4429 MB, disk waits 16754; killed 0, restarts 0; errors none

### Whole turns

- turn 2 main: most own memory 1465 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 5 main: most own memory 1502 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 3 two: most own memory 1708 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 4 two: most own memory 1789 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
