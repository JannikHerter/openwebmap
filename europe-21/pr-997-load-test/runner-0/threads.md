`*` starts the second thread. Milliseconds, main → #997, pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### normal

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 12 → 12 | 79 → 81 | 181 → 205 | 678 → 718 | 74 / 88 | 78 / 86 | 1.00 |
| trips, all | 522 / 522 | 245 → 251 | 937 → 1,005 | 1,391 → 1,709 | 1,799 → 2,320 | 961 / 932 | 1,005 / 1,004 | 1.01 |
| trips in a city | 306 / 306 | 204 → 206 | 557 → 593 | 1,115 → 1,634 | 1,630 → 2,048 | 557 / 580 | 642 / 583 | 0.99 |
| trips 30-300 km | 174 / 174 | 416 → 409 | 937 → 1,004 | 1,261 → 1,312 | 1,285 → 1,617 | 937 / 932 | 948 / 1,004 | 1.02 |
| departures | 524 / 524 | 5.1 → 5.1 | 31 → 38 | 88 → 93 | 125 → 353 | 31 / 29 | 37 / 38 | 0.99 |
| car < 30 km, now | 68 / 68 | 30 → 31 | 82 → 95 | 1,061 → 986 | 1,061 → 986 | 80 / 106 | 115 / 95 | 1.04 |
| car < 30 km, no time * | 72 / 72 | 71 → 56 | 134 → 171 | 229 → 430 | 229 → 430 | 173 / 121 | 171 / 290 | 0.87 |
| car 30-150 km, now | 16 / 16 | 60 → 65 | 105 → 299 | 105 → 299 | 105 → 299 | 105 / 104 | 299 / 113 | 1.09 |
| car 30-150 km, no time * | 30 / 30 | 160 → 126 | 373 → 280 | 460 → 394 | 460 → 394 | 373 / 460 | 274 / 394 | 0.84 |
| car 150-500 km, now | 22 / 22 | 83 → 86 | 235 → 214 | 374 → 325 | 374 → 325 | 374 / 235 | 196 / 325 | 1.06 |
| car 150-500 km, no time * | 14 / 14 | 169 → 144 | 368 → 560 | 368 → 560 | 368 → 560 | 316 / 368 | 560 / 421 | 0.80 |
| car 500-1000 km * | 116 / 116 | 416 → 354 | 1,029 → 981 | 2,831 → 3,261 | 3,025 → 3,514 | 1,087 / 1,029 | 1,006 / 981 | 0.81 |
| car over 1000 km | 36 / 36 | 679 → 645 | 1,636 → 1,963 | 2,091 → 2,407 | 2,091 → 2,407 | 1,636 / 2,091 | 1,963 / 2,407 | 0.97 |
| bike | 104 / 104 | 86 → 87 | 228 → 213 | 262 → 290 | 262 → 335 | 227 / 258 | 213 / 237 | 1.04 |
| walk | 58 / 58 | 19 → 22 | 100 → 72 | 138 → 105 | 138 → 105 | 100 / 66 | 72 / 68 | 1.02 |
| lanes, speed limits | 182 / 182 | 11 → 11 | 119 → 111 | 319 → 452 | 335 → 511 | 131 / 119 | 129 / 111 | 1.00 |
| traffic match | 2138 / 2138 | 6.7 → 6.8 | 22 → 24 | 42 → 58 | 140 → 187 | 23 / 21 | 26 / 23 | 1.02 |
| map tile | 3982 / 3982 | 1.5 → 1.6 | 4.3 → 4.7 | 8.0 → 9.0 | 27 → 42 | 4.1 / 4.3 | 4.7 / 4.8 | 1.05 |

- turn 1 main: cores busy 1.35, CPU of Valhalla 98 s, MOTIS 59 s; own memory of Valhalla 1122 MB, threads 38, waited for a core: valhalla 6.5 s, motis 3.0 s, geocoder 3.5 s, transit 3.7 s; read again 644 MB, disk waits 19730; killed 0, restarts 0; errors none
- turn 4 main: cores busy 1.37, CPU of Valhalla 102 s, MOTIS 60 s; own memory of Valhalla 1099 MB, threads 37, waited for a core: valhalla 6.4 s, motis 2.5 s, geocoder 3.6 s, transit 3.6 s; read again 621 MB, disk waits 19769; killed 0, restarts 0; errors none
- turn 2 new: cores busy 1.42, CPU of Valhalla 105 s, MOTIS 60 s; own memory of Valhalla 1307 MB, threads 37, waited for a core: valhalla 8.2 s, motis 3.5 s, geocoder 3.6 s, transit 4.0 s; read again 741 MB, disk waits 20456; killed 0, restarts 0; errors none
- turn 3 new: cores busy 1.43, CPU of Valhalla 106 s, MOTIS 60 s; own memory of Valhalla 1309 MB, threads 38, waited for a core: valhalla 8.3 s, motis 3.1 s, geocoder 3.5 s, transit 3.9 s; read again 722 MB, disk waits 20157; killed 0, restarts 0; errors none

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 3780 / 3780 | 15 → 16 | 144 → 145 | 327 → 341 | 1,052 → 882 | 130 / 154 | 159 / 137 | 1.03 |
| trips, all | 502 / 502 | 365 → 382 | 3,507 → 3,911 | 7,160 → 6,164 | 8,681 → 8,089 | 3,225 / 4,805 | 4,136 / 3,876 | 1.06 |
| trips in a city | 304 / 304 | 257 → 261 | 1,728 → 2,436 | 3,778 → 3,876 | 7,982 → 4,853 | 1,482 / 2,817 | 2,328 / 2,444 | 1.08 |
| trips 30-300 km | 162 / 162 | 592 → 650 | 5,863 → 5,644 | 7,306 → 6,480 | 8,681 → 6,632 | 3,995 / 6,713 | 5,793 / 4,894 | 1.04 |
| departures | 468 / 468 | 7.5 → 7.2 | 41 → 53 | 115 → 165 | 482 → 245 | 39 / 57 | 42 / 60 | 0.98 |
| car < 30 km, now | 236 / 236 | 53 → 62 | 701 → 835 | 3,171 → 2,045 | 4,000 → 6,708 | 478 / 754 | 835 / 852 | 1.10 |
| car < 30 km, no time * | 238 / 238 | 92 → 84 | 639 → 839 | 1,486 → 1,510 | 2,127 → 2,198 | 608 / 968 | 839 / 1,064 | 0.89 |
| car 30-150 km, now | 108 / 108 | 84 → 102 | 1,618 → 1,744 | 2,558 → 2,262 | 2,987 → 2,343 | 1,452 / 2,499 | 1,487 / 1,840 | 1.10 |
| car 30-150 km, no time * | 90 / 90 | 194 → 175 | 1,211 → 1,573 | 2,360 → 2,499 | 2,360 → 2,499 | 1,171 / 1,211 | 992 / 1,573 | 0.92 |
| car 150-500 km, now | 80 / 80 | 118 → 116 | 628 → 738 | 1,147 → 966 | 1,147 → 966 | 597 / 661 | 738 / 587 | 1.02 |
| car 150-500 km, no time * | 80 / 80 | 350 → 254 | 1,577 → 1,196 | 2,859 → 2,563 | 2,859 → 2,563 | 1,217 / 1,713 | 1,050 / 1,196 | 0.77 |
| car 500-1000 km * | 414 / 414 | 758 → 667 | 3,284 → 3,060 | 5,312 → 5,714 | 8,608 → 8,652 | 3,124 / 3,350 | 2,994 / 3,108 | 0.90 |
| car over 1000 km | 118 / 118 | 988 → 1,202 | 2,818 → 3,137 | 4,235 → 3,432 | 5,212 → 3,646 | 2,549 / 3,249 | 3,130 / 3,432 | 1.05 |
| bike | 308 / 308 | 126 → 129 | 732 → 977 | 2,379 → 2,005 | 3,192 → 2,096 | 754 / 651 | 1,498 / 756 | 1.02 |
| walk | 316 / 316 | 33 → 36 | 245 → 357 | 831 → 1,091 | 2,483 → 3,861 | 158 / 342 | 316 / 538 | 1.06 |
| lanes, speed limits | 902 / 902 | 19 → 21 | 761 → 811 | 2,020 → 1,628 | 5,021 → 2,244 | 564 / 926 | 772 / 883 | 1.09 |
| traffic match | 8498 / 8498 | 9.7 → 10 | 314 → 515 | 1,792 → 1,677 | 5,043 → 3,296 | 226 / 502 | 381 / 618 | 1.08 |
| map tile | 16108 / 16108 | 1.7 → 1.7 | 7.2 → 6.7 | 34 → 15 | 463 → 176 | 6.4 / 8.4 | 7.0 / 6.4 | 0.99 |

- turn 1 main: cores busy 2.61, CPU of Valhalla 306 s, MOTIS 68 s; own memory of Valhalla 1476 MB, threads 37, waited for a core: valhalla 45.3 s, motis 12.6 s, geocoder 16.2 s, transit 7.8 s; read again 6545 MB, disk waits 69539; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 4 main: cores busy 2.63, CPU of Valhalla 308 s, MOTIS 68 s; own memory of Valhalla 1448 MB, threads 37, waited for a core: valhalla 47.5 s, motis 11.5 s, geocoder 16.5 s, transit 7.5 s; read again 7024 MB, disk waits 72675; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 2 new: cores busy 2.70, CPU of Valhalla 317 s, MOTIS 68 s; own memory of Valhalla 1709 MB, threads 37, waited for a core: valhalla 54.3 s, motis 12.9 s, geocoder 17.4 s, transit 8.5 s; read again 7679 MB, disk waits 76367; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 3 new: cores busy 2.74, CPU of Valhalla 321 s, MOTIS 69 s; own memory of Valhalla 1657 MB, threads 38, waited for a core: valhalla 57.1 s, motis 14.0 s, geocoder 17.0 s, transit 8.5 s; read again 8019 MB, disk waits 79069; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 1 long car route at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 768 / 768 | 13 → 15 | 72 → 85 | 182 → 231 | 562 → 676 | 77 / 70 | 87 / 78 | 1.14 |
| trips, all | 374 / 374 | 272 → 311 | 1,137 → 1,105 | 1,872 → 1,753 | 2,577 → 2,394 | 1,181 / 1,075 | 1,042 / 1,105 | 1.06 |
| trips in a city | 218 / 218 | 223 → 248 | 841 → 846 | 1,187 → 1,019 | 1,438 → 1,207 | 841 / 790 | 846 / 837 | 1.06 |
| trips 30-300 km | 126 / 126 | 468 → 490 | 1,137 → 1,083 | 1,461 → 1,472 | 1,476 → 1,561 | 1,112 / 1,137 | 1,026 / 1,105 | 1.03 |
| departures | 342 / 342 | 6.3 → 6.5 | 38 → 32 | 129 → 120 | 171 → 146 | 29 / 43 | 31 / 58 | 1.07 |
| car < 30 km, now | 42 / 42 | 32 → 40 | 156 → 235 | 426 → 432 | 426 → 432 | 132 / 156 | 235 / 234 | 1.08 |
| car < 30 km, no time * | 58 / 58 | 96 → 112 | 365 → 571 | 513 → 630 | 513 → 630 | 346 / 365 | 598 / 512 | 1.05 |
| car 30-150 km, now | 20 / 20 | 40 → 56 | 433 → 435 | 508 → 699 | 508 → 699 | 508 / 433 | 699 / 420 | 1.21 |
| car 30-150 km, no time * | 16 / 16 | 184 → 181 | 318 → 820 | 318 → 820 | 318 → 820 | 318 / 282 | 820 / 559 | 1.22 |
| car 150-500 km, now | 10 / 10 | 174 → 158 | 225 → 279 | 225 → 279 | 225 → 279 | 225 / 216 | 237 / 279 | 1.05 |
| car 150-500 km, no time * | 10 / 10 | 191 → 201 | 353 → 414 | 353 → 414 | 353 → 414 | 353 / 322 | 414 / 394 | 1.08 |
| car 500-1000 km * | 66 / 66 | 456 → 454 | 1,159 → 1,065 | 1,521 → 1,546 | 1,521 → 1,546 | 1,159 / 1,280 | 1,141 / 1,065 | 0.94 |
| car over 1000 km | 26 / 26 | 769 → 828 | 2,742 → 3,525 | 2,938 → 3,558 | 2,938 → 3,558 | 2,938 / 2,742 | 3,525 / 3,558 | 1.13 |
| always running * | 797 / 960 | 377 → 307 | 934 → 791 | 1,307 → 1,268 | 1,500 → 1,557 | 908 / 960 | 800 / 791 | 0.92 |
| bike | 74 / 74 | 87 → 96 | 190 → 247 | 265 → 420 | 265 → 420 | 190 / 199 | 303 / 247 | 1.10 |
| walk | 30 / 30 | 32 → 45 | 271 → 233 | 294 → 260 | 294 → 260 | 294 / 271 | 260 / 233 | 1.22 |
| lanes, speed limits | 198 / 198 | 14 → 17 | 131 → 144 | 367 → 496 | 370 → 526 | 131 / 240 | 148 / 89 | 1.19 |
| traffic match | 1598 / 1598 | 8.1 → 9.6 | 27 → 33 | 43 → 60 | 109 → 495 | 30 / 26 | 33 / 33 | 1.16 |
| map tile | 3044 / 3044 | 1.8 → 2.0 | 5.3 → 5.8 | 10 → 9.7 | 32 → 42 | 5.5 / 5.0 | 5.8 / 5.8 | 1.13 |

- turn 1 main: cores busy 2.42, CPU of Valhalla 234 s, MOTIS 49 s; own memory of Valhalla 1256 MB, threads 37, waited for a core: valhalla 9.9 s, motis 4.6 s, geocoder 3.0 s, transit 4.5 s; read again 3064 MB, disk waits 24086; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 4 main: cores busy 2.42, CPU of Valhalla 236 s, MOTIS 48 s; own memory of Valhalla 1295 MB, threads 37, waited for a core: valhalla 9.6 s, motis 4.1 s, geocoder 3.2 s, transit 4.7 s; read again 3233 MB, disk waits 23791; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 2 new: cores busy 2.76, CPU of Valhalla 281 s, MOTIS 48 s; own memory of Valhalla 1620 MB, threads 35, waited for a core: valhalla 16.2 s, motis 5.2 s, geocoder 4.0 s, transit 5.2 s; read again 3931 MB, disk waits 31298; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 3 new: cores busy 2.76, CPU of Valhalla 282 s, MOTIS 49 s; own memory of Valhalla 1526 MB, threads 37, waited for a core: valhalla 16.1 s, motis 5.2 s, geocoder 3.4 s, transit 5.1 s; read again 3823 MB, disk waits 27052; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 3 long car routes at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 20 → 21 | 137 → 137 | 310 → 324 | 464 → 828 | 143 / 134 | 137 / 138 | 1.01 |
| trips, all | 522 / 522 | 450 → 497 | 1,839 → 2,114 | 2,784 → 3,013 | 7,851 → 8,486 | 1,853 / 1,820 | 2,247 / 1,774 | 1.09 |
| trips in a city | 304 / 304 | 382 → 414 | 1,048 → 1,135 | 1,853 → 2,143 | 2,399 → 2,752 | 1,075 / 1,048 | 1,309 / 1,038 | 1.12 |
| trips 30-300 km | 174 / 174 | 677 → 746 | 1,839 → 2,114 | 2,387 → 2,710 | 2,784 → 3,241 | 1,853 / 1,754 | 2,178 / 1,739 | 1.08 |
| departures | 524 / 524 | 9.3 → 8.9 | 66 → 68 | 162 → 262 | 410 → 655 | 61 / 66 | 59 / 68 | 1.00 |
| car < 30 km, now | 72 / 72 | 74 → 119 | 302 → 544 | 323 → 842 | 323 → 842 | 307 / 302 | 803 / 544 | 1.56 |
| car < 30 km, no time * | 72 / 72 | 159 → 205 | 366 → 871 | 622 → 1,322 | 622 → 1,322 | 416 / 339 | 619 / 1,066 | 1.25 |
| car 30-150 km, now | 20 / 20 | 156 → 174 | 247 → 901 | 283 → 965 | 283 → 965 | 283 / 247 | 901 / 965 | 1.64 |
| car 30-150 km, no time * | 30 / 30 | 281 → 490 | 939 → 1,086 | 1,156 → 1,131 | 1,156 → 1,131 | 1,156 / 877 | 1,086 / 1,131 | 1.33 |
| car 150-500 km, now | 22 / 22 | 185 → 230 | 444 → 631 | 456 → 894 | 456 → 894 | 456 / 444 | 894 / 631 | 1.33 |
| car 150-500 km, no time * | 14 / 14 | 350 → 371 | 1,467 → 1,440 | 1,467 → 1,440 | 1,467 → 1,440 | 1,467 / 919 | 1,440 / 773 | 0.98 |
| car 500-1000 km * | 112 / 112 | 926 → 1,131 | 2,448 → 2,659 | 2,948 → 3,726 | 3,814 → 4,065 | 2,448 / 2,503 | 3,176 / 2,531 | 1.09 |
| car over 1000 km | 40 / 40 | 1,666 → 2,150 | 3,617 → 4,760 | 4,004 → 6,132 | 4,004 → 6,132 | 3,617 / 3,230 | 4,760 / 4,352 | 1.29 |
| always running * | 1967 / 1886 | 592 → 618 | 1,670 → 1,674 | 2,422 → 2,706 | 3,964 → 4,275 | 1,681 / 1,663 | 1,714 / 1,659 | 0.66 |
| bike | 98 / 98 | 244 → 377 | 1,033 → 1,103 | 1,203 → 1,381 | 1,203 → 1,381 | 1,097 / 1,010 | 1,100 / 1,103 | 1.39 |
| walk | 50 / 50 | 44 → 71 | 162 → 384 | 235 → 512 | 235 → 512 | 124 / 162 | 407 / 249 | 1.42 |
| lanes, speed limits | 186 / 186 | 28 → 36 | 264 → 404 | 401 → 735 | 632 → 907 | 251 / 275 | 404 / 504 | 1.24 |
| traffic match | 2138 / 2138 | 16 → 22 | 98 → 304 | 398 → 617 | 995 → 1,229 | 97 / 98 | 332 / 257 | 1.34 |
| map tile | 3982 / 3982 | 2.6 → 2.5 | 7.2 → 7.5 | 12 → 18 | 42 → 728 | 7.4 / 6.9 | 7.9 / 6.9 | 0.95 |

- turn 1 main: cores busy 3.83, CPU of Valhalla 625 s, MOTIS 73 s; own memory of Valhalla 1507 MB, threads 37, waited for a core: valhalla 74.4 s, motis 17.9 s, geocoder 6.9 s, transit 10.5 s; read again 3399 MB, disk waits 17411; killed 0, restarts 0; errors none
- turn 4 main: cores busy 3.84, CPU of Valhalla 624 s, MOTIS 74 s; own memory of Valhalla 1517 MB, threads 38, waited for a core: valhalla 74.8 s, motis 18.6 s, geocoder 6.9 s, transit 10.6 s; read again 3497 MB, disk waits 15442; killed 0, restarts 0; errors none
- turn 2 new: cores busy 3.90, CPU of Valhalla 626 s, MOTIS 73 s; own memory of Valhalla 1860 MB, threads 39, waited for a core: valhalla 114.7 s, motis 18.5 s, geocoder 7.6 s, transit 10.4 s; read again 3990 MB, disk waits 19991; killed 0, restarts 0; errors none
- turn 3 new: cores busy 3.90, CPU of Valhalla 627 s, MOTIS 73 s; own memory of Valhalla 1863 MB, threads 39, waited for a core: valhalla 112.6 s, motis 18.8 s, geocoder 6.8 s, transit 10.4 s; read again 4197 MB, disk waits 19726; killed 0, restarts 0; errors none

### Whole turns

- turn 1 main: most own memory 1507 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 4 main: most own memory 1517 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 2 new: most own memory 1860 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 3 new: most own memory 1863 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
