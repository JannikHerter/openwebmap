## two, usual
`*` starts the second thread. Milliseconds, main → #997 (two), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 4142 / 4142 | 19 → 19 | 165 → 178 | 476 → 407 | 1,463 → 1,136 | 165 / 163 | 179 / 178 | 1.00 |
| trips, all | 588 / 588 | 489 → 492 | 2,118 → 2,119 | 2,695 → 3,038 | 3,932 → 3,517 | 2,156 / 2,055 | 2,119 / 2,255 | 1.01 |
| trips in a city | 336 / 336 | 356 → 380 | 1,575 → 1,579 | 2,439 → 2,510 | 2,695 → 3,517 | 1,575 / 1,554 | 1,532 / 1,587 | 1.03 |
| trips 30-300 km | 200 / 200 | 713 → 754 | 2,117 → 2,038 | 3,222 → 2,794 | 3,676 → 3,213 | 2,117 / 2,104 | 1,897 / 2,038 | 0.97 |
| departures | 616 / 616 | 8.5 → 9.4 | 75 → 88 | 162 → 182 | 273 → 472 | 54 / 84 | 97 / 85 | 1.03 |
| car < 30 km, now | 676 / 676 | 64 → 64 | 417 → 402 | 807 → 718 | 10,913 → 13,176 | 447 / 378 | 387 / 419 | 0.98 |
| car 30-150 km, now | 268 / 268 | 100 → 99 | 584 → 639 | 1,011 → 840 | 1,054 → 1,000 | 646 / 575 | 639 / 667 | 1.01 |
| car 150-500 km, now | 188 / 188 | 188 → 195 | 889 → 844 | 1,470 → 1,449 | 1,708 → 1,634 | 890 / 889 | 919 / 816 | 1.03 |
| car 500-1000 km * | 132 / 132 | 997 → 757 | 3,133 → 2,984 | 5,010 → 4,109 | 5,434 → 5,061 | 3,133 / 2,767 | 2,969 / 3,050 | 0.82 |
| car over 1000 km | 66 / 66 | 1,668 → 1,569 | 3,819 → 3,378 | 4,357 → 4,138 | 4,357 → 4,138 | 3,819 / 4,276 | 3,562 / 3,372 | 0.95 |
| bike | 438 / 438 | 161 → 165 | 659 → 761 | 1,251 → 1,197 | 1,947 → 2,060 | 673 / 659 | 901 / 735 | 0.99 |
| walk | 356 / 356 | 45 → 46 | 220 → 297 | 476 → 624 | 857 → 756 | 200 / 223 | 274 / 326 | 1.03 |
| lanes, speed limits | 1140 / 1140 | 22 → 23 | 293 → 282 | 721 → 665 | 1,374 → 1,189 | 299 / 287 | 258 / 292 | 1.00 |
| traffic match | 9582 / 9582 | 12 → 12 | 87 → 88 | 365 → 313 | 906 → 1,516 | 81 / 94 | 88 / 89 | 1.01 |
| map tile | 18082 / 18082 | 2.3 → 2.3 | 7.5 → 7.5 | 15 → 15 | 92 → 70 | 7.7 / 7.4 | 7.5 / 7.5 | 1.01 |

- turn 1 two: cores busy 2.66, CPU of Valhalla 283 s, MOTIS 97 s; own memory of Valhalla 1460 MB, threads 38, waited for a core: valhalla 50.8 s, motis 14.2 s, geocoder 23.7 s, transit 11.2 s; read again 3836 MB, disk waits 62791; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 two: cores busy 2.62, CPU of Valhalla 283 s, MOTIS 93 s; own memory of Valhalla 1473 MB, threads 39, waited for a core: valhalla 50.7 s, motis 14.3 s, geocoder 22.8 s, transit 11.0 s; read again 4161 MB, disk waits 65619; killed 0, restarts 0; errors none
- turn 2 main: cores busy 2.64, CPU of Valhalla 286 s, MOTIS 96 s; own memory of Valhalla 1355 MB, threads 39, waited for a core: valhalla 46.8 s, motis 14.4 s, geocoder 22.6 s, transit 10.5 s; read again 3747 MB, disk waits 60548; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 5 main: cores busy 2.61, CPU of Valhalla 282 s, MOTIS 96 s; own memory of Valhalla 1441 MB, threads 37, waited for a core: valhalla 47.3 s, motis 14.7 s, geocoder 22.8 s, transit 10.3 s; read again 3831 MB, disk waits 67794; killed 0, restarts 0; errors none

### Whole turns

- turn 1 two: most own memory 1715 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 6 two: most own memory 1733 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 2 main: most own memory 1517 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 5 main: most own memory 1521 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
## two, threads
`*` starts the second thread. Milliseconds, main → #997 (two), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 4142 / 4142 | 25 → 27 | 247 → 232 | 544 → 534 | 1,504 → 1,635 | 250 / 238 | 238 / 226 | 1.02 |
| trips, all | 588 / 588 | 869 → 1,048 | 4,004 → 5,098 | 6,389 → 7,418 | 8,477 → 11,145 | 4,321 / 3,575 | 4,851 / 5,180 | 1.14 |
| trips in a city | 336 / 336 | 655 → 788 | 3,652 → 4,976 | 6,645 → 6,647 | 8,477 → 11,145 | 4,152 / 3,251 | 4,540 / 5,180 | 1.17 |
| trips 30-300 km | 200 / 200 | 1,127 → 1,222 | 4,455 → 5,098 | 6,263 → 6,764 | 7,415 → 7,806 | 4,066 / 4,455 | 4,558 / 5,098 | 1.08 |
| departures | 616 / 616 | 11 → 12 | 74 → 87 | 188 → 222 | 515 → 427 | 68 / 79 | 90 / 65 | 1.01 |
| car < 30 km, now | 278 / 278 | 161 → 201 | 1,618 → 1,848 | 5,153 → 7,338 | 6,580 → 8,172 | 1,700 / 1,276 | 1,946 / 1,652 | 1.14 |
| car < 30 km, no time * | 284 / 284 | 250 → 249 | 1,414 → 1,439 | 2,541 → 2,310 | 4,413 → 2,705 | 1,683 / 1,345 | 1,410 / 1,439 | 1.00 |
| car 30-150 km, now | 112 / 112 | 215 → 320 | 1,269 → 1,674 | 1,820 → 2,236 | 2,038 → 2,827 | 1,240 / 1,408 | 1,778 / 1,326 | 1.26 |
| car 30-150 km, no time * | 98 / 98 | 429 → 438 | 1,556 → 1,775 | 1,909 → 3,202 | 1,909 → 3,202 | 1,591 / 1,352 | 1,851 / 1,277 | 0.97 |
| car 150-500 km, now | 90 / 90 | 308 → 371 | 1,163 → 1,919 | 2,511 → 2,495 | 2,511 → 2,495 | 1,150 / 1,163 | 1,919 / 1,886 | 1.25 |
| car 150-500 km, no time * | 92 / 92 | 800 → 870 | 2,554 → 2,569 | 3,695 → 4,783 | 3,695 → 4,783 | 2,749 / 2,105 | 2,974 / 2,334 | 0.95 |
| car 500-1000 km * | 490 / 490 | 1,549 → 1,577 | 4,742 → 5,294 | 6,729 → 7,447 | 8,211 → 8,872 | 4,923 / 4,539 | 5,490 / 5,059 | 0.94 |
| car over 1000 km | 144 / 144 | 1,985 → 2,249 | 4,832 → 5,335 | 6,897 → 6,481 | 6,898 → 7,527 | 4,859 / 4,832 | 5,823 / 5,335 | 1.06 |
| bike | 368 / 368 | 378 → 482 | 1,467 → 1,724 | 1,841 → 2,450 | 2,186 → 2,793 | 1,501 / 1,430 | 1,677 / 1,727 | 1.12 |
| walk | 338 / 338 | 70 → 96 | 1,112 → 1,322 | 1,634 → 1,748 | 1,983 → 2,256 | 1,164 / 876 | 1,397 / 1,055 | 1.19 |
| lanes, speed limits | 978 / 978 | 49 → 61 | 1,071 → 1,432 | 1,747 → 2,377 | 2,647 → 5,790 | 1,222 / 923 | 1,717 / 1,273 | 1.18 |
| traffic match | 9582 / 9582 | 27 → 36 | 1,001 → 1,336 | 1,664 → 2,249 | 4,947 → 7,503 | 1,102 / 860 | 1,418 / 1,280 | 1.18 |
| map tile | 18082 / 18082 | 2.8 → 2.9 | 8.8 → 8.6 | 17 → 18 | 82 → 71 | 9.1 / 8.5 | 8.7 / 8.6 | 1.02 |

- turn 1 two: cores busy 3.53, CPU of Valhalla 502 s, MOTIS 101 s; own memory of Valhalla 1715 MB, threads 39, waited for a core: valhalla 130.1 s, motis 23.3 s, geocoder 31.6 s, transit 15.1 s; read again 7975 MB, disk waits 89610; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 two: cores busy 3.43, CPU of Valhalla 483 s, MOTIS 99 s; own memory of Valhalla 1733 MB, threads 38, waited for a core: valhalla 121.4 s, motis 22.4 s, geocoder 29.8 s, transit 14.6 s; read again 8522 MB, disk waits 89850; killed 0, restarts 0; errors none
- turn 2 main: cores busy 3.42, CPU of Valhalla 485 s, MOTIS 101 s; own memory of Valhalla 1483 MB, threads 38, waited for a core: valhalla 113.7 s, motis 22.4 s, geocoder 30.6 s, transit 14.9 s; read again 7376 MB, disk waits 84721; killed 0, restarts 0; errors none
- turn 5 main: cores busy 3.39, CPU of Valhalla 477 s, MOTIS 99 s; own memory of Valhalla 1521 MB, threads 37, waited for a core: valhalla 107.0 s, motis 21.3 s, geocoder 29.1 s, transit 14.0 s; read again 7278 MB, disk waits 85291; killed 0, restarts 0; errors none

### Whole turns

- turn 1 two: most own memory 1715 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 6 two: most own memory 1733 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 2 main: most own memory 1517 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 5 main: most own memory 1521 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
## zero, usual
`*` starts the second thread. Milliseconds, main → #997 (zero), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 4142 / 4142 | 19 → 19 | 165 → 184 | 476 → 440 | 1,463 → 1,125 | 165 / 163 | 192 / 177 | 1.01 |
| trips, all | 588 / 588 | 489 → 514 | 2,118 → 2,162 | 2,695 → 2,835 | 3,932 → 3,365 | 2,156 / 2,055 | 1,923 / 2,297 | 1.01 |
| trips in a city | 336 / 336 | 356 → 390 | 1,575 → 1,550 | 2,439 → 2,610 | 2,695 → 3,365 | 1,575 / 1,554 | 1,532 / 1,709 | 1.02 |
| trips 30-300 km | 200 / 200 | 713 → 756 | 2,117 → 2,162 | 3,222 → 2,893 | 3,676 → 3,347 | 2,117 / 2,104 | 1,892 / 2,362 | 1.00 |
| departures | 616 / 616 | 8.5 → 8.7 | 75 → 59 | 162 → 118 | 273 → 412 | 54 / 84 | 56 / 60 | 1.00 |
| car < 30 km, now | 676 / 676 | 64 → 63 | 417 → 420 | 807 → 887 | 10,913 → 12,913 | 447 / 378 | 499 / 396 | 1.01 |
| car 30-150 km, now | 268 / 268 | 100 → 94 | 584 → 616 | 1,011 → 961 | 1,054 → 1,410 | 646 / 575 | 581 / 776 | 1.02 |
| car 150-500 km, now | 188 / 188 | 188 → 189 | 889 → 1,008 | 1,470 → 1,162 | 1,708 → 1,479 | 890 / 889 | 859 / 1,022 | 1.10 |
| car 500-1000 km * | 132 / 132 | 997 → 1,001 | 3,133 → 3,323 | 5,010 → 5,526 | 5,434 → 6,186 | 3,133 / 2,767 | 3,040 / 3,323 | 1.01 |
| car over 1000 km | 66 / 66 | 1,668 → 1,671 | 3,819 → 3,711 | 4,357 → 5,852 | 4,357 → 5,852 | 3,819 / 4,276 | 3,685 / 4,932 | 0.99 |
| bike | 438 / 438 | 161 → 165 | 659 → 747 | 1,251 → 1,215 | 1,947 → 2,084 | 673 / 659 | 730 / 759 | 0.99 |
| walk | 356 / 356 | 45 → 45 | 220 → 297 | 476 → 630 | 857 → 875 | 200 / 223 | 297 / 313 | 1.03 |
| lanes, speed limits | 1140 / 1140 | 22 → 23 | 293 → 312 | 721 → 694 | 1,374 → 1,352 | 299 / 287 | 316 / 304 | 1.01 |
| traffic match | 9582 / 9582 | 12 → 13 | 87 → 110 | 365 → 435 | 906 → 1,019 | 81 / 94 | 98 / 134 | 1.02 |
| map tile | 18082 / 18082 | 2.3 → 2.4 | 7.5 → 7.9 | 15 → 16 | 92 → 67 | 7.7 / 7.4 | 7.8 / 8.0 | 1.02 |

- turn 2 main: cores busy 2.64, CPU of Valhalla 286 s, MOTIS 96 s; own memory of Valhalla 1355 MB, threads 39, waited for a core: valhalla 46.8 s, motis 14.4 s, geocoder 22.6 s, transit 10.5 s; read again 3747 MB, disk waits 60548; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 5 main: cores busy 2.61, CPU of Valhalla 282 s, MOTIS 96 s; own memory of Valhalla 1441 MB, threads 37, waited for a core: valhalla 47.3 s, motis 14.7 s, geocoder 22.8 s, transit 10.3 s; read again 3831 MB, disk waits 67794; killed 0, restarts 0; errors none
- turn 3 zero: cores busy 2.64, CPU of Valhalla 284 s, MOTIS 96 s; own memory of Valhalla 1469 MB, threads 37, waited for a core: valhalla 49.4 s, motis 14.4 s, geocoder 23.6 s, transit 10.6 s; read again 4026 MB, disk waits 65035; killed 0, restarts 0; errors none
- turn 4 zero: cores busy 2.64, CPU of Valhalla 286 s, MOTIS 96 s; own memory of Valhalla 1485 MB, threads 38, waited for a core: valhalla 49.8 s, motis 14.8 s, geocoder 22.5 s, transit 10.4 s; read again 4130 MB, disk waits 63089; killed 0, restarts 0; errors none

### Whole turns

- turn 2 main: most own memory 1517 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 5 main: most own memory 1521 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 3 zero: most own memory 1549 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 4 zero: most own memory 1641 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
## zero, threads
`*` starts the second thread. Milliseconds, main → #997 (zero), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 4142 / 4142 | 25 → 26 | 247 → 240 | 544 → 563 | 1,504 → 1,357 | 250 / 238 | 241 / 237 | 1.00 |
| trips, all | 588 / 588 | 869 → 834 | 4,004 → 3,937 | 6,389 → 5,183 | 8,477 → 6,302 | 4,321 / 3,575 | 3,813 / 4,114 | 0.99 |
| trips in a city | 336 / 336 | 655 → 626 | 3,652 → 3,813 | 6,645 → 5,183 | 8,477 → 6,302 | 4,152 / 3,251 | 3,651 / 3,824 | 0.98 |
| trips 30-300 km | 200 / 200 | 1,127 → 1,163 | 4,455 → 4,392 | 6,263 → 4,953 | 7,415 → 5,706 | 4,066 / 4,455 | 4,338 / 4,676 | 1.00 |
| departures | 616 / 616 | 11 → 10 | 74 → 88 | 188 → 193 | 515 → 458 | 68 / 79 | 107 / 73 | 1.00 |
| car < 30 km, now | 278 / 278 | 161 → 147 | 1,618 → 1,093 | 5,153 → 5,394 | 6,580 → 6,909 | 1,700 / 1,276 | 1,101 / 1,093 | 0.98 |
| car < 30 km, no time * | 284 / 284 | 250 → 217 | 1,414 → 1,046 | 2,541 → 1,819 | 4,413 → 4,232 | 1,683 / 1,345 | 957 / 1,058 | 0.92 |
| car 30-150 km, now | 112 / 112 | 215 → 176 | 1,269 → 944 | 1,820 → 1,437 | 2,038 → 1,565 | 1,240 / 1,408 | 837 / 1,122 | 1.00 |
| car 30-150 km, no time * | 98 / 98 | 429 → 416 | 1,556 → 1,202 | 1,909 → 1,931 | 1,909 → 1,931 | 1,591 / 1,352 | 1,202 / 1,056 | 0.94 |
| car 150-500 km, now | 90 / 90 | 308 → 311 | 1,163 → 1,580 | 2,511 → 1,966 | 2,511 → 1,966 | 1,150 / 1,163 | 1,105 / 1,728 | 0.98 |
| car 150-500 km, no time * | 92 / 92 | 800 → 733 | 2,554 → 2,304 | 3,695 → 4,377 | 3,695 → 4,377 | 2,749 / 2,105 | 2,304 / 2,239 | 0.97 |
| car 500-1000 km * | 490 / 490 | 1,549 → 1,464 | 4,742 → 4,568 | 6,729 → 6,919 | 8,211 → 8,242 | 4,923 / 4,539 | 4,166 / 4,754 | 0.98 |
| car over 1000 km | 144 / 144 | 1,985 → 1,756 | 4,832 → 4,275 | 6,897 → 5,447 | 6,898 → 6,283 | 4,859 / 4,832 | 4,275 / 4,541 | 0.91 |
| bike | 368 / 368 | 378 → 359 | 1,467 → 1,394 | 1,841 → 1,702 | 2,186 → 2,405 | 1,501 / 1,430 | 1,249 / 1,444 | 0.93 |
| walk | 338 / 338 | 70 → 76 | 1,112 → 898 | 1,634 → 1,592 | 1,983 → 2,318 | 1,164 / 876 | 548 / 1,041 | 1.00 |
| lanes, speed limits | 978 / 978 | 49 → 47 | 1,071 → 949 | 1,747 → 1,646 | 2,647 → 2,527 | 1,222 / 923 | 838 / 1,060 | 0.99 |
| traffic match | 9582 / 9582 | 27 → 26 | 1,001 → 874 | 1,664 → 1,475 | 4,947 → 5,178 | 1,102 / 860 | 782 / 958 | 0.97 |
| map tile | 18082 / 18082 | 2.8 → 2.9 | 8.8 → 8.9 | 17 → 18 | 82 → 66 | 9.1 / 8.5 | 8.9 / 8.9 | 1.02 |

- turn 2 main: cores busy 3.42, CPU of Valhalla 485 s, MOTIS 101 s; own memory of Valhalla 1483 MB, threads 38, waited for a core: valhalla 113.7 s, motis 22.4 s, geocoder 30.6 s, transit 14.9 s; read again 7376 MB, disk waits 84721; killed 0, restarts 0; errors none
- turn 5 main: cores busy 3.39, CPU of Valhalla 477 s, MOTIS 99 s; own memory of Valhalla 1521 MB, threads 37, waited for a core: valhalla 107.0 s, motis 21.3 s, geocoder 29.1 s, transit 14.0 s; read again 7278 MB, disk waits 85291; killed 0, restarts 0; errors none
- turn 3 zero: cores busy 3.36, CPU of Valhalla 456 s, MOTIS 104 s; own memory of Valhalla 1549 MB, threads 37, waited for a core: valhalla 103.1 s, motis 23.2 s, geocoder 29.7 s, transit 13.7 s; read again 6258 MB, disk waits 80588; killed 0, restarts 0; errors none
- turn 4 zero: cores busy 3.40, CPU of Valhalla 476 s, MOTIS 101 s; own memory of Valhalla 1641 MB, threads 37, waited for a core: valhalla 109.0 s, motis 22.4 s, geocoder 29.1 s, transit 14.8 s; read again 7281 MB, disk waits 84971; killed 0, restarts 0; errors none

### Whole turns

- turn 2 main: most own memory 1517 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 5 main: most own memory 1521 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 3 zero: most own memory 1549 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 4 zero: most own memory 1641 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
