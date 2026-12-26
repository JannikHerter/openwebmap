## one
`*` starts the second thread. Milliseconds, main → #997 (one), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### normal

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 12 → 13 | 78 → 83 | 187 → 224 | 759 → 780 | 78 / 79 | 76 / 84 | 1.05 |
| trips, all | 522 / 522 | 239 → 254 | 1,000 → 1,024 | 1,365 → 1,787 | 2,362 → 2,819 | 998 / 1,017 | 1,007 / 1,047 | 1.04 |
| trips in a city | 306 / 306 | 201 → 215 | 582 → 566 | 1,053 → 1,493 | 1,494 → 1,916 | 580 / 607 | 540 / 594 | 1.04 |
| trips 30-300 km | 174 / 174 | 392 → 427 | 998 → 985 | 1,296 → 1,403 | 1,357 → 1,604 | 998 / 984 | 941 / 1,047 | 1.06 |
| departures | 524 / 524 | 5.9 → 6.3 | 33 → 32 | 66 → 78 | 211 → 155 | 40 / 33 | 27 / 37 | 1.05 |
| car < 30 km, now | 68 / 68 | 33 → 32 | 95 → 84 | 1,135 → 1,204 | 1,135 → 1,204 | 151 / 95 | 81 / 91 | 1.03 |
| car < 30 km, no time * | 72 / 72 | 69 → 62 | 140 → 194 | 278 → 244 | 278 → 244 | 173 / 140 | 194 / 229 | 0.92 |
| car 30-150 km, now | 16 / 16 | 63 → 67 | 110 → 139 | 110 → 139 | 110 → 139 | 110 / 103 | 134 / 139 | 1.13 |
| car 30-150 km, no time * | 30 / 30 | 163 → 136 | 333 → 314 | 520 → 540 | 520 → 540 | 333 / 520 | 314 / 540 | 0.89 |
| car 150-500 km, now | 22 / 22 | 84 → 91 | 172 → 332 | 199 → 378 | 199 → 378 | 172 / 199 | 378 / 332 | 1.10 |
| car 150-500 km, no time * | 14 / 14 | 171 → 144 | 378 → 470 | 378 → 470 | 378 → 470 | 314 / 378 | 458 / 470 | 0.87 |
| car 500-1000 km * | 116 / 116 | 451 → 381 | 1,093 → 1,002 | 2,859 → 3,735 | 2,882 → 3,739 | 1,093 / 1,120 | 951 / 1,087 | 0.80 |
| car over 1000 km | 36 / 36 | 727 → 797 | 1,918 → 2,349 | 1,962 → 2,488 | 1,962 → 2,488 | 1,962 / 1,918 | 2,349 / 2,488 | 1.08 |
| bike | 104 / 104 | 86 → 90 | 282 → 248 | 435 → 280 | 459 → 318 | 291 / 282 | 230 / 267 | 1.01 |
| walk | 58 / 58 | 24 → 23 | 72 → 61 | 98 → 104 | 98 → 104 | 72 / 67 | 61 / 59 | 1.04 |
| lanes, speed limits | 182 / 182 | 11 → 12 | 129 → 142 | 482 → 329 | 492 → 1,014 | 138 / 129 | 142 / 151 | 1.04 |
| traffic match | 2138 / 2138 | 7.1 → 7.7 | 23 → 26 | 43 → 60 | 214 → 146 | 23 / 24 | 25 / 29 | 1.07 |
| map tile | 3982 / 3982 | 1.8 → 1.9 | 5.0 → 5.4 | 8.0 → 8.4 | 19 → 16 | 5.1 / 4.9 | 5.1 / 5.7 | 1.08 |

- turn 1 main: cores busy 1.41, CPU of Valhalla 101 s, MOTIS 59 s; own memory of Valhalla 1094 MB, threads 37, waited for a core: valhalla 7.3 s, motis 2.9 s, geocoder 3.7 s, transit 4.3 s; read again 633 MB, disk waits 19895; killed 0, restarts 0; errors none
- turn 6 main: cores busy 1.40, CPU of Valhalla 101 s, MOTIS 59 s; own memory of Valhalla 1197 MB, threads 37, waited for a core: valhalla 7.3 s, motis 3.1 s, geocoder 3.4 s, transit 4.2 s; read again 640 MB, disk waits 19820; killed 0, restarts 0; errors none
- turn 3 one: cores busy 1.50, CPU of Valhalla 107 s, MOTIS 59 s; own memory of Valhalla 1341 MB, threads 37, waited for a core: valhalla 7.8 s, motis 3.0 s, geocoder 3.7 s, transit 4.1 s; read again 731 MB, disk waits 20607; killed 0, restarts 0; errors none
- turn 4 one: cores busy 1.55, CPU of Valhalla 112 s, MOTIS 63 s; own memory of Valhalla 1325 MB, threads 37, waited for a core: valhalla 9.4 s, motis 3.8 s, geocoder 3.9 s, transit 4.9 s; read again 721 MB, disk waits 19956; killed 0, restarts 0; errors none

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 3780 / 3780 | 15 → 18 | 132 → 164 | 283 → 334 | 998 → 1,111 | 132 / 133 | 166 / 162 | 1.13 |
| trips, all | 502 / 502 | 344 → 410 | 3,295 → 5,380 | 5,984 → 8,862 | 10,123 → 10,721 | 3,210 / 3,640 | 4,613 / 7,397 | 1.14 |
| trips in a city | 304 / 304 | 254 → 277 | 1,849 → 2,650 | 3,470 → 6,454 | 5,324 → 8,259 | 1,405 / 2,275 | 2,853 / 2,650 | 1.11 |
| trips 30-300 km | 162 / 162 | 558 → 705 | 5,278 → 7,936 | 6,516 → 9,372 | 7,194 → 9,586 | 4,459 / 5,610 | 7,134 / 8,158 | 1.19 |
| departures | 468 / 468 | 8.1 → 9.3 | 52 → 41 | 190 → 156 | 298 → 290 | 55 / 45 | 39 / 42 | 1.12 |
| car < 30 km, now | 236 / 236 | 55 → 68 | 645 → 804 | 1,948 → 3,548 | 3,931 → 4,736 | 760 / 645 | 866 / 804 | 1.19 |
| car < 30 km, no time * | 238 / 238 | 92 → 96 | 679 → 928 | 1,372 → 1,418 | 2,173 → 1,603 | 680 / 662 | 754 / 1,207 | 1.04 |
| car 30-150 km, now | 108 / 108 | 88 → 104 | 1,923 → 1,900 | 2,635 → 3,091 | 2,721 → 8,572 | 1,923 / 2,492 | 1,897 / 2,898 | 1.16 |
| car 30-150 km, no time * | 90 / 90 | 187 → 202 | 919 → 1,794 | 2,463 → 3,014 | 2,463 → 3,014 | 919 / 818 | 1,341 / 2,066 | 1.03 |
| car 150-500 km, now | 80 / 80 | 112 → 148 | 760 → 759 | 932 → 1,216 | 932 → 1,216 | 725 / 760 | 743 / 874 | 1.07 |
| car 150-500 km, no time * | 80 / 80 | 330 → 335 | 1,455 → 1,522 | 2,893 → 2,770 | 2,893 → 2,770 | 1,018 / 1,455 | 1,275 / 1,522 | 0.96 |
| car 500-1000 km * | 414 / 414 | 726 → 747 | 3,293 → 3,595 | 5,002 → 6,112 | 5,919 → 9,250 | 3,140 / 3,511 | 3,523 / 3,734 | 0.98 |
| car over 1000 km | 118 / 118 | 1,150 → 1,261 | 3,060 → 3,379 | 3,944 → 5,929 | 4,109 → 8,855 | 3,060 / 3,113 | 3,117 / 4,514 | 1.18 |
| bike | 308 / 308 | 128 → 151 | 747 → 1,114 | 2,027 → 2,391 | 2,497 → 3,435 | 824 / 633 | 1,114 / 1,150 | 1.16 |
| walk | 316 / 316 | 33 → 44 | 257 → 523 | 984 → 1,518 | 2,320 → 2,989 | 292 / 244 | 498 / 526 | 1.27 |
| lanes, speed limits | 902 / 902 | 20 → 25 | 613 → 1,134 | 1,786 → 2,677 | 3,910 → 3,547 | 547 / 650 | 925 / 1,257 | 1.22 |
| traffic match | 8498 / 8498 | 10 → 13 | 370 → 742 | 1,761 → 2,488 | 3,545 → 4,970 | 376 / 365 | 611 / 906 | 1.20 |
| map tile | 16108 / 16108 | 1.9 → 2.2 | 6.8 → 7.6 | 14 → 15 | 55 → 60 | 6.7 / 6.9 | 7.7 / 7.6 | 1.15 |

- turn 1 main: cores busy 2.67, CPU of Valhalla 307 s, MOTIS 66 s; own memory of Valhalla 1458 MB, threads 38, waited for a core: valhalla 48.8 s, motis 13.1 s, geocoder 16.7 s, transit 8.6 s; read again 7050 MB, disk waits 71793; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 main: cores busy 2.66, CPU of Valhalla 306 s, MOTIS 66 s; own memory of Valhalla 1457 MB, threads 37, waited for a core: valhalla 47.8 s, motis 13.8 s, geocoder 16.7 s, transit 8.4 s; read again 7073 MB, disk waits 73079; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 3 one: cores busy 2.83, CPU of Valhalla 325 s, MOTIS 67 s; own memory of Valhalla 1670 MB, threads 38, waited for a core: valhalla 60.5 s, motis 14.1 s, geocoder 18.7 s, transit 9.0 s; read again 7639 MB, disk waits 72082; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 4 one: cores busy 2.94, CPU of Valhalla 346 s, MOTIS 70 s; own memory of Valhalla 1666 MB, threads 38, waited for a core: valhalla 70.2 s, motis 16.7 s, geocoder 19.1 s, transit 9.5 s; read again 7837 MB, disk waits 77932; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 1 long car route at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 768 / 768 | 15 → 16 | 77 → 83 | 198 → 207 | 613 → 546 | 77 / 79 | 87 / 73 | 1.04 |
| trips, all | 374 / 374 | 270 → 308 | 1,093 → 1,172 | 1,846 → 2,292 | 2,471 → 2,660 | 1,093 / 1,129 | 1,172 / 1,130 | 1.10 |
| trips in a city | 218 / 218 | 210 → 242 | 808 → 839 | 1,032 → 1,027 | 1,246 → 1,324 | 738 / 887 | 841 / 781 | 1.10 |
| trips 30-300 km | 126 / 126 | 444 → 486 | 1,100 → 1,172 | 1,349 → 1,523 | 1,538 → 1,550 | 1,086 / 1,129 | 1,298 / 1,083 | 1.11 |
| departures | 342 / 342 | 6.8 → 8.0 | 43 → 50 | 102 → 110 | 166 → 217 | 44 / 43 | 61 / 38 | 1.15 |
| car < 30 km, now | 42 / 42 | 29 → 43 | 274 → 169 | 567 → 591 | 567 → 591 | 143 / 274 | 169 / 152 | 1.08 |
| car < 30 km, no time * | 58 / 58 | 103 → 105 | 314 → 412 | 402 → 624 | 402 → 624 | 362 / 287 | 296 / 412 | 1.03 |
| car 30-150 km, now | 20 / 20 | 44 → 57 | 365 → 446 | 413 → 522 | 413 → 522 | 413 / 365 | 522 / 446 | 1.18 |
| car 30-150 km, no time * | 16 / 16 | 144 → 192 | 392 → 548 | 392 → 548 | 392 → 548 | 392 / 321 | 277 / 548 | 1.14 |
| car 150-500 km, now | 10 / 10 | 165 → 201 | 343 → 370 | 343 → 370 | 343 → 370 | 343 / 271 | 370 / 286 | 1.11 |
| car 150-500 km, no time * | 10 / 10 | 201 → 233 | 429 → 360 | 429 → 360 | 429 → 360 | 305 / 429 | 340 / 360 | 1.06 |
| car 500-1000 km * | 66 / 66 | 521 → 488 | 1,055 → 975 | 1,728 → 1,818 | 1,728 → 1,818 | 1,055 / 1,195 | 1,013 / 911 | 0.91 |
| car over 1000 km | 26 / 26 | 775 → 858 | 2,575 → 3,218 | 2,579 → 3,506 | 2,579 → 3,506 | 2,575 / 2,579 | 3,506 / 3,218 | 1.07 |
| always running * | 759 / 919 | 391 → 322 | 1,001 → 843 | 1,317 → 1,287 | 2,031 → 1,708 | 956 / 1,006 | 856 / 802 | 0.68 |
| bike | 74 / 74 | 96 → 94 | 214 → 276 | 272 → 321 | 272 → 321 | 200 / 251 | 293 / 233 | 1.03 |
| walk | 30 / 30 | 33 → 43 | 198 → 252 | 231 → 382 | 231 → 382 | 231 / 198 | 382 / 252 | 1.21 |
| lanes, speed limits | 198 / 198 | 16 → 18 | 98 → 110 | 372 → 496 | 511 → 681 | 98 / 124 | 110 / 161 | 1.17 |
| traffic match | 1598 / 1598 | 8.8 → 10 | 31 → 35 | 53 → 64 | 266 → 126 | 32 / 31 | 35 / 35 | 1.13 |
| map tile | 3044 / 3044 | 2.2 → 2.4 | 6.1 → 6.3 | 10 → 11 | 40 → 87 | 6.1 / 6.2 | 6.4 / 6.2 | 1.10 |

- turn 1 main: cores busy 2.46, CPU of Valhalla 234 s, MOTIS 47 s; own memory of Valhalla 1295 MB, threads 37, waited for a core: valhalla 10.7 s, motis 4.3 s, geocoder 3.4 s, transit 5.1 s; read again 3236 MB, disk waits 23455; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 main: cores busy 2.48, CPU of Valhalla 236 s, MOTIS 47 s; own memory of Valhalla 1298 MB, threads 37, waited for a core: valhalla 10.0 s, motis 4.0 s, geocoder 3.6 s, transit 5.1 s; read again 3434 MB, disk waits 25068; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 3 one: cores busy 2.81, CPU of Valhalla 278 s, MOTIS 49 s; own memory of Valhalla 1441 MB, threads 36, waited for a core: valhalla 17.4 s, motis 5.9 s, geocoder 4.0 s, transit 6.0 s; read again 3643 MB, disk waits 24027; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 4 one: cores busy 2.78, CPU of Valhalla 277 s, MOTIS 48 s; own memory of Valhalla 1467 MB, threads 38, waited for a core: valhalla 15.8 s, motis 4.8 s, geocoder 3.5 s, transit 5.5 s; read again 3962 MB, disk waits 27424; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 3 long car routes at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 22 → 22 | 135 → 137 | 340 → 353 | 706 → 589 | 135 / 135 | 139 / 137 | 0.99 |
| trips, all | 522 / 522 | 445 → 495 | 2,008 → 2,073 | 3,120 → 2,999 | 8,787 → 8,376 | 1,969 / 2,008 | 1,990 / 2,073 | 1.06 |
| trips in a city | 304 / 304 | 379 → 400 | 1,065 → 1,326 | 1,804 → 1,988 | 2,354 → 2,859 | 1,012 / 1,119 | 1,417 / 1,113 | 1.07 |
| trips 30-300 km | 174 / 174 | 715 → 747 | 2,121 → 2,085 | 2,839 → 2,747 | 2,914 → 2,839 | 2,134 / 2,087 | 1,990 / 2,094 | 1.06 |
| departures | 524 / 524 | 10 → 11 | 58 → 58 | 236 → 216 | 397 → 707 | 58 / 50 | 49 / 62 | 1.05 |
| car < 30 km, now | 72 / 72 | 82 → 97 | 313 → 540 | 4,068 → 1,139 | 4,068 → 1,139 | 397 / 235 | 540 / 815 | 1.11 |
| car < 30 km, no time * | 72 / 72 | 144 → 191 | 446 → 505 | 545 → 703 | 545 → 703 | 446 / 363 | 525 / 505 | 1.15 |
| car 30-150 km, now | 20 / 20 | 153 → 178 | 297 → 518 | 322 → 664 | 322 → 664 | 297 / 322 | 518 / 664 | 1.06 |
| car 30-150 km, no time * | 30 / 30 | 361 → 353 | 1,082 → 972 | 1,094 → 1,369 | 1,094 → 1,369 | 1,094 / 1,053 | 1,369 / 972 | 1.07 |
| car 150-500 km, now | 22 / 22 | 181 → 182 | 542 → 452 | 691 → 530 | 691 → 530 | 691 / 542 | 530 / 452 | 1.09 |
| car 150-500 km, no time * | 14 / 14 | 357 → 384 | 1,563 → 1,396 | 1,563 → 1,396 | 1,563 → 1,396 | 1,563 / 871 | 1,396 / 904 | 1.04 |
| car 500-1000 km * | 112 / 112 | 995 → 1,068 | 2,634 → 2,754 | 3,756 → 4,052 | 3,833 → 4,552 | 2,634 / 2,740 | 2,870 / 2,754 | 1.04 |
| car over 1000 km | 40 / 40 | 1,742 → 1,978 | 3,148 → 4,040 | 4,420 → 4,716 | 4,420 → 4,716 | 3,148 / 3,122 | 4,040 / 3,602 | 1.10 |
| always running * | 1865 / 1830 | 618 → 616 | 1,810 → 1,782 | 2,439 → 2,793 | 4,541 → 7,635 | 1,783 / 1,824 | 1,782 / 1,759 | 1.22 |
| bike | 98 / 98 | 263 → 288 | 855 → 994 | 1,207 → 1,364 | 1,207 → 1,364 | 826 / 855 | 1,024 / 950 | 1.10 |
| walk | 50 / 50 | 47 → 61 | 196 → 176 | 868 → 296 | 868 → 296 | 120 / 196 | 176 / 163 | 1.17 |
| lanes, speed limits | 186 / 186 | 31 → 38 | 266 → 392 | 405 → 651 | 771 → 810 | 356 / 245 | 474 / 390 | 1.16 |
| traffic match | 2138 / 2138 | 18 → 21 | 135 → 202 | 510 → 555 | 4,081 → 1,372 | 137 / 130 | 214 / 195 | 1.18 |
| map tile | 3982 / 3982 | 3.0 → 3.0 | 7.8 → 7.7 | 16 → 14 | 49 → 34 | 7.7 / 7.9 | 8.1 / 7.3 | 1.00 |

- turn 1 main: cores busy 3.87, CPU of Valhalla 613 s, MOTIS 73 s; own memory of Valhalla 1432 MB, threads 38, waited for a core: valhalla 80.1 s, motis 18.0 s, geocoder 7.4 s, transit 11.7 s; read again 3160 MB, disk waits 15276; killed 0, restarts 0; errors none
- turn 6 main: cores busy 3.85, CPU of Valhalla 608 s, MOTIS 73 s; own memory of Valhalla 1472 MB, threads 37, waited for a core: valhalla 81.5 s, motis 19.1 s, geocoder 7.6 s, transit 11.4 s; read again 3239 MB, disk waits 16506; killed 0, restarts 0; errors none
- turn 3 one: cores busy 3.92, CPU of Valhalla 612 s, MOTIS 74 s; own memory of Valhalla 1768 MB, threads 38, waited for a core: valhalla 102.5 s, motis 20.3 s, geocoder 7.5 s, transit 11.9 s; read again 3840 MB, disk waits 18362; killed 0, restarts 0; errors none
- turn 4 one: cores busy 3.93, CPU of Valhalla 617 s, MOTIS 73 s; own memory of Valhalla 1777 MB, threads 38, waited for a core: valhalla 106.7 s, motis 19.6 s, geocoder 7.2 s, transit 11.6 s; read again 4157 MB, disk waits 18064; killed 0, restarts 0; errors none

### Whole turns

- turn 1 main: most own memory 1458 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 6 main: most own memory 1472 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 3 one: most own memory 1768 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 4 one: most own memory 1777 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
## two
`*` starts the second thread. Milliseconds, main → #997 (two), pooled; in brackets the 95 % of each turn. `each`: the same request in both, the middle of #997 ÷ main.

### normal

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 12 → 12 | 78 → 85 | 187 → 198 | 759 → 746 | 78 / 79 | 92 / 79 | 1.04 |
| trips, all | 522 / 522 | 239 → 245 | 1,000 → 1,005 | 1,365 → 1,879 | 2,362 → 2,716 | 998 / 1,017 | 1,048 / 972 | 1.03 |
| trips in a city | 306 / 306 | 201 → 202 | 582 → 556 | 1,053 → 1,147 | 1,494 → 2,173 | 580 / 607 | 558 / 546 | 1.05 |
| trips 30-300 km | 174 / 174 | 392 → 423 | 998 → 1,005 | 1,296 → 1,222 | 1,357 → 1,333 | 998 / 984 | 1,048 / 972 | 1.00 |
| departures | 524 / 524 | 5.9 → 6.3 | 33 → 36 | 66 → 96 | 211 → 209 | 40 / 33 | 33 / 36 | 1.02 |
| car < 30 km, now | 68 / 68 | 33 → 32 | 95 → 90 | 1,135 → 1,169 | 1,135 → 1,169 | 151 / 95 | 109 / 90 | 1.04 |
| car < 30 km, no time * | 72 / 72 | 69 → 67 | 140 → 182 | 278 → 250 | 278 → 250 | 173 / 140 | 246 / 160 | 0.90 |
| car 30-150 km, now | 16 / 16 | 63 → 55 | 110 → 166 | 110 → 166 | 110 → 166 | 110 / 103 | 147 / 166 | 0.99 |
| car 30-150 km, no time * | 30 / 30 | 163 → 126 | 333 → 475 | 520 → 591 | 520 → 591 | 333 / 520 | 591 / 436 | 0.84 |
| car 150-500 km, now | 22 / 22 | 84 → 90 | 172 → 180 | 199 → 209 | 199 → 209 | 172 / 199 | 209 / 173 | 1.05 |
| car 150-500 km, no time * | 14 / 14 | 171 → 141 | 378 → 288 | 378 → 288 | 378 → 288 | 314 / 378 | 288 / 239 | 0.82 |
| car 500-1000 km * | 116 / 116 | 451 → 383 | 1,093 → 783 | 2,859 → 3,323 | 2,882 → 3,586 | 1,093 / 1,120 | 858 / 783 | 0.81 |
| car over 1000 km | 36 / 36 | 727 → 752 | 1,918 → 2,770 | 1,962 → 2,782 | 1,962 → 2,782 | 1,962 / 1,918 | 2,782 / 2,770 | 1.01 |
| bike | 104 / 104 | 86 → 93 | 282 → 279 | 435 → 344 | 459 → 559 | 291 / 282 | 324 / 260 | 1.06 |
| walk | 58 / 58 | 24 → 22 | 72 → 64 | 98 → 109 | 98 → 109 | 72 / 67 | 64 / 63 | 0.99 |
| lanes, speed limits | 182 / 182 | 11 → 12 | 129 → 123 | 482 → 310 | 492 → 660 | 138 / 129 | 165 / 114 | 1.04 |
| traffic match | 2138 / 2138 | 7.1 → 7.5 | 23 → 26 | 43 → 66 | 214 → 217 | 23 / 24 | 27 / 26 | 1.04 |
| map tile | 3982 / 3982 | 1.8 → 1.9 | 5.0 → 5.2 | 8.0 → 8.8 | 19 → 31 | 5.1 / 4.9 | 5.4 / 5.0 | 1.06 |

- turn 1 main: cores busy 1.41, CPU of Valhalla 101 s, MOTIS 59 s; own memory of Valhalla 1094 MB, threads 37, waited for a core: valhalla 7.3 s, motis 2.9 s, geocoder 3.7 s, transit 4.3 s; read again 633 MB, disk waits 19895; killed 0, restarts 0; errors none
- turn 6 main: cores busy 1.40, CPU of Valhalla 101 s, MOTIS 59 s; own memory of Valhalla 1197 MB, threads 37, waited for a core: valhalla 7.3 s, motis 3.1 s, geocoder 3.4 s, transit 4.2 s; read again 640 MB, disk waits 19820; killed 0, restarts 0; errors none
- turn 2 two: cores busy 1.52, CPU of Valhalla 111 s, MOTIS 61 s; own memory of Valhalla 1247 MB, threads 37, waited for a core: valhalla 9.3 s, motis 3.7 s, geocoder 4.0 s, transit 4.4 s; read again 693 MB, disk waits 19946; killed 0, restarts 0; errors none
- turn 5 two: cores busy 1.48, CPU of Valhalla 107 s, MOTIS 59 s; own memory of Valhalla 1331 MB, threads 37, waited for a core: valhalla 7.9 s, motis 3.0 s, geocoder 3.6 s, transit 4.5 s; read again 720 MB, disk waits 19993; killed 0, restarts 0; errors none

### very busy

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 3780 / 3780 | 15 → 16 | 132 → 145 | 283 → 307 | 998 → 1,012 | 132 / 133 | 141 / 149 | 1.07 |
| trips, all | 502 / 502 | 344 → 374 | 3,295 → 5,025 | 5,984 → 7,395 | 10,123 → 10,126 | 3,210 / 3,640 | 4,707 / 5,546 | 1.10 |
| trips in a city | 304 / 304 | 254 → 283 | 1,849 → 2,602 | 3,470 → 6,097 | 5,324 → 6,486 | 1,405 / 2,275 | 2,602 / 2,852 | 1.09 |
| trips 30-300 km | 162 / 162 | 558 → 620 | 5,278 → 6,258 | 6,516 → 8,094 | 7,194 → 9,341 | 4,459 / 5,610 | 6,146 / 6,639 | 1.13 |
| departures | 468 / 468 | 8.1 → 8.7 | 52 → 57 | 190 → 314 | 298 → 460 | 55 / 45 | 53 / 64 | 1.06 |
| car < 30 km, now | 236 / 236 | 55 → 65 | 645 → 700 | 1,948 → 2,195 | 3,931 → 4,477 | 760 / 645 | 651 / 867 | 1.08 |
| car < 30 km, no time * | 238 / 238 | 92 → 90 | 679 → 1,050 | 1,372 → 1,689 | 2,173 → 1,898 | 680 / 662 | 1,083 / 1,050 | 0.99 |
| car 30-150 km, now | 108 / 108 | 88 → 99 | 1,923 → 2,042 | 2,635 → 2,706 | 2,721 → 2,717 | 1,923 / 2,492 | 2,209 / 2,042 | 1.09 |
| car 30-150 km, no time * | 90 / 90 | 187 → 176 | 919 → 1,161 | 2,463 → 2,220 | 2,463 → 2,220 | 919 / 818 | 1,060 / 1,161 | 0.91 |
| car 150-500 km, now | 80 / 80 | 112 → 124 | 760 → 869 | 932 → 1,436 | 932 → 1,436 | 725 / 760 | 717 / 869 | 1.09 |
| car 150-500 km, no time * | 80 / 80 | 330 → 274 | 1,455 → 1,537 | 2,893 → 2,989 | 2,893 → 2,989 | 1,018 / 1,455 | 1,537 / 1,262 | 0.82 |
| car 500-1000 km * | 414 / 414 | 726 → 716 | 3,293 → 3,334 | 5,002 → 5,521 | 5,919 → 11,030 | 3,140 / 3,511 | 3,231 / 3,356 | 0.93 |
| car over 1000 km | 118 / 118 | 1,150 → 1,280 | 3,060 → 3,698 | 3,944 → 5,134 | 4,109 → 5,181 | 3,060 / 3,113 | 3,698 / 3,924 | 1.13 |
| bike | 308 / 308 | 128 → 141 | 747 → 1,249 | 2,027 → 2,289 | 2,497 → 3,294 | 824 / 633 | 1,395 / 1,249 | 1.09 |
| walk | 316 / 316 | 33 → 38 | 257 → 734 | 984 → 1,535 | 2,320 → 2,622 | 292 / 244 | 751 / 645 | 1.11 |
| lanes, speed limits | 902 / 902 | 20 → 24 | 613 → 1,047 | 1,786 → 1,981 | 3,910 → 10,330 | 547 / 650 | 978 / 1,105 | 1.13 |
| traffic match | 8498 / 8498 | 10 → 12 | 370 → 819 | 1,761 → 1,964 | 3,545 → 10,184 | 376 / 365 | 792 / 838 | 1.13 |
| map tile | 16108 / 16108 | 1.9 → 2.1 | 6.8 → 7.2 | 14 → 15 | 55 → 85 | 6.7 / 6.9 | 7.1 / 7.3 | 1.08 |

- turn 1 main: cores busy 2.67, CPU of Valhalla 307 s, MOTIS 66 s; own memory of Valhalla 1458 MB, threads 38, waited for a core: valhalla 48.8 s, motis 13.1 s, geocoder 16.7 s, transit 8.6 s; read again 7050 MB, disk waits 71793; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 main: cores busy 2.66, CPU of Valhalla 306 s, MOTIS 66 s; own memory of Valhalla 1457 MB, threads 37, waited for a core: valhalla 47.8 s, motis 13.8 s, geocoder 16.7 s, transit 8.4 s; read again 7073 MB, disk waits 73079; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 2 two: cores busy 2.77, CPU of Valhalla 320 s, MOTIS 66 s; own memory of Valhalla 1610 MB, threads 39, waited for a core: valhalla 59.0 s, motis 14.6 s, geocoder 17.6 s, transit 8.9 s; read again 7636 MB, disk waits 76872; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 5 two: cores busy 2.82, CPU of Valhalla 325 s, MOTIS 68 s; own memory of Valhalla 1803 MB, threads 39, waited for a core: valhalla 62.6 s, motis 15.9 s, geocoder 18.0 s, transit 9.4 s; read again 7889 MB, disk waits 76951; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 1 long car route at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 768 / 768 | 15 → 16 | 77 → 85 | 198 → 168 | 613 → 603 | 77 / 79 | 83 / 85 | 1.03 |
| trips, all | 374 / 374 | 270 → 304 | 1,093 → 1,180 | 1,846 → 1,790 | 2,471 → 2,845 | 1,093 / 1,129 | 1,187 / 1,171 | 1.10 |
| trips in a city | 218 / 218 | 210 → 259 | 808 → 786 | 1,032 → 995 | 1,246 → 1,415 | 738 / 887 | 786 / 784 | 1.11 |
| trips 30-300 km | 126 / 126 | 444 → 481 | 1,100 → 1,176 | 1,349 → 1,599 | 1,538 → 1,691 | 1,086 / 1,129 | 1,180 / 1,171 | 1.08 |
| departures | 342 / 342 | 6.8 → 8.3 | 43 → 37 | 102 → 146 | 166 → 216 | 44 / 43 | 37 / 38 | 1.10 |
| car < 30 km, now | 42 / 42 | 29 → 43 | 274 → 302 | 567 → 575 | 567 → 575 | 143 / 274 | 302 / 201 | 1.20 |
| car < 30 km, no time * | 58 / 58 | 103 → 115 | 314 → 454 | 402 → 561 | 402 → 561 | 362 / 287 | 475 / 332 | 1.07 |
| car 30-150 km, now | 20 / 20 | 44 → 55 | 365 → 443 | 413 → 445 | 413 → 445 | 413 / 365 | 445 / 423 | 1.16 |
| car 30-150 km, no time * | 16 / 16 | 144 → 185 | 392 → 712 | 392 → 712 | 392 → 712 | 392 / 321 | 712 / 712 | 1.34 |
| car 150-500 km, now | 10 / 10 | 165 → 197 | 343 → 276 | 343 → 276 | 343 → 276 | 343 / 271 | 276 / 268 | 1.10 |
| car 150-500 km, no time * | 10 / 10 | 201 → 211 | 429 → 372 | 429 → 372 | 429 → 372 | 305 / 429 | 372 / 371 | 1.05 |
| car 500-1000 km * | 66 / 66 | 521 → 444 | 1,055 → 1,128 | 1,728 → 1,843 | 1,728 → 1,843 | 1,055 / 1,195 | 1,789 / 1,098 | 0.91 |
| car over 1000 km | 26 / 26 | 775 → 853 | 2,575 → 3,685 | 2,579 → 4,414 | 2,579 → 4,414 | 2,575 / 2,579 | 4,414 / 3,685 | 1.12 |
| always running * | 759 / 901 | 391 → 327 | 1,001 → 849 | 1,317 → 1,320 | 2,031 → 1,735 | 956 / 1,006 | 885 / 843 | 0.64 |
| bike | 74 / 74 | 96 → 99 | 214 → 275 | 272 → 350 | 272 → 350 | 200 / 251 | 287 / 210 | 1.06 |
| walk | 30 / 30 | 33 → 44 | 198 → 214 | 231 → 319 | 231 → 319 | 231 / 198 | 214 / 319 | 1.04 |
| lanes, speed limits | 198 / 198 | 16 → 17 | 98 → 105 | 372 → 475 | 511 → 514 | 98 / 124 | 122 / 88 | 1.13 |
| traffic match | 1598 / 1598 | 8.8 → 10 | 31 → 34 | 53 → 60 | 266 → 288 | 32 / 31 | 34 / 34 | 1.12 |
| map tile | 3044 / 3044 | 2.2 → 2.5 | 6.1 → 6.4 | 10 → 11 | 40 → 26 | 6.1 / 6.2 | 6.4 / 6.3 | 1.14 |

- turn 1 main: cores busy 2.46, CPU of Valhalla 234 s, MOTIS 47 s; own memory of Valhalla 1295 MB, threads 37, waited for a core: valhalla 10.7 s, motis 4.3 s, geocoder 3.4 s, transit 5.1 s; read again 3236 MB, disk waits 23455; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 6 main: cores busy 2.48, CPU of Valhalla 236 s, MOTIS 47 s; own memory of Valhalla 1298 MB, threads 37, waited for a core: valhalla 10.0 s, motis 4.0 s, geocoder 3.6 s, transit 5.1 s; read again 3434 MB, disk waits 25068; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 2 two: cores busy 2.82, CPU of Valhalla 282 s, MOTIS 50 s; own memory of Valhalla 1527 MB, threads 38, waited for a core: valhalla 17.6 s, motis 5.8 s, geocoder 3.8 s, transit 5.9 s; read again 3861 MB, disk waits 28062; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}
- turn 5 two: cores busy 2.81, CPU of Valhalla 282 s, MOTIS 48 s; own memory of Valhalla 1549 MB, threads 33, waited for a core: valhalla 17.2 s, motis 5.2 s, geocoder 3.9 s, transit 6.1 s; read again 3899 MB, disk waits 26305; killed 0, restarts 0; errors {'car 500-1000 km: HTTP 400': 1}

### normal, 3 long car routes at all times

| | number | middle | 95 % | 99 % | slowest | 95 % per turn, main | … #997 | each |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typing, a round | 956 / 956 | 22 → 21 | 135 → 143 | 340 → 374 | 706 → 669 | 135 / 135 | 135 / 148 | 0.97 |
| trips, all | 522 / 522 | 445 → 489 | 2,008 → 2,011 | 3,120 → 3,158 | 8,787 → 8,763 | 1,969 / 2,008 | 2,206 / 2,003 | 1.10 |
| trips in a city | 304 / 304 | 379 → 409 | 1,065 → 1,227 | 1,804 → 2,361 | 2,354 → 2,714 | 1,012 / 1,119 | 1,244 / 1,145 | 1.13 |
| trips 30-300 km | 174 / 174 | 715 → 747 | 2,121 → 1,998 | 2,839 → 2,929 | 2,914 → 2,947 | 2,134 / 2,087 | 1,909 / 1,998 | 1.08 |
| departures | 524 / 524 | 10 → 11 | 58 → 75 | 236 → 387 | 397 → 799 | 58 / 50 | 71 / 75 | 1.05 |
| car < 30 km, now | 72 / 72 | 82 → 105 | 313 → 340 | 4,068 → 802 | 4,068 → 802 | 397 / 235 | 482 / 340 | 1.20 |
| car < 30 km, no time * | 72 / 72 | 144 → 198 | 446 → 751 | 545 → 1,108 | 545 → 1,108 | 446 / 363 | 923 / 727 | 1.40 |
| car 30-150 km, now | 20 / 20 | 153 → 225 | 297 → 800 | 322 → 851 | 322 → 851 | 297 / 322 | 851 / 800 | 1.27 |
| car 30-150 km, no time * | 30 / 30 | 361 → 412 | 1,082 → 1,267 | 1,094 → 1,532 | 1,094 → 1,532 | 1,094 / 1,053 | 1,532 / 976 | 1.20 |
| car 150-500 km, now | 22 / 22 | 181 → 238 | 542 → 615 | 691 → 632 | 691 → 632 | 691 / 542 | 615 / 632 | 1.14 |
| car 150-500 km, no time * | 14 / 14 | 357 → 492 | 1,563 → 1,635 | 1,563 → 1,635 | 1,563 → 1,635 | 1,563 / 871 | 1,400 / 1,635 | 1.31 |
| car 500-1000 km * | 112 / 112 | 995 → 1,108 | 2,634 → 2,635 | 3,756 → 4,030 | 3,833 → 4,191 | 2,634 / 2,740 | 2,657 / 2,635 | 1.07 |
| car over 1000 km | 40 / 40 | 1,742 → 2,271 | 3,148 → 4,202 | 4,420 → 4,515 | 4,420 → 4,515 | 3,148 / 3,122 | 4,202 / 4,102 | 1.19 |
| always running * | 1865 / 1776 | 618 → 653 | 1,810 → 1,809 | 2,439 → 2,685 | 4,541 → 5,945 | 1,783 / 1,824 | 1,858 / 1,808 | 1.31 |
| bike | 98 / 98 | 263 → 376 | 855 → 1,181 | 1,207 → 1,709 | 1,207 → 1,709 | 826 / 855 | 1,277 / 974 | 1.26 |
| walk | 50 / 50 | 47 → 58 | 196 → 312 | 868 → 644 | 868 → 644 | 120 / 196 | 312 / 171 | 1.18 |
| lanes, speed limits | 186 / 186 | 31 → 37 | 266 → 412 | 405 → 568 | 771 → 585 | 356 / 245 | 400 / 453 | 1.15 |
| traffic match | 2138 / 2138 | 18 → 23 | 135 → 245 | 510 → 552 | 4,081 → 1,126 | 137 / 130 | 272 / 225 | 1.24 |
| map tile | 3982 / 3982 | 3.0 → 3.1 | 7.8 → 7.8 | 16 → 14 | 49 → 47 | 7.7 / 7.9 | 8.1 / 7.7 | 1.01 |

- turn 1 main: cores busy 3.87, CPU of Valhalla 613 s, MOTIS 73 s; own memory of Valhalla 1432 MB, threads 38, waited for a core: valhalla 80.1 s, motis 18.0 s, geocoder 7.4 s, transit 11.7 s; read again 3160 MB, disk waits 15276; killed 0, restarts 0; errors none
- turn 6 main: cores busy 3.85, CPU of Valhalla 608 s, MOTIS 73 s; own memory of Valhalla 1472 MB, threads 37, waited for a core: valhalla 81.5 s, motis 19.1 s, geocoder 7.6 s, transit 11.4 s; read again 3239 MB, disk waits 16506; killed 0, restarts 0; errors none
- turn 2 two: cores busy 3.90, CPU of Valhalla 612 s, MOTIS 74 s; own memory of Valhalla 1736 MB, threads 38, waited for a core: valhalla 114.8 s, motis 20.4 s, geocoder 7.2 s, transit 11.8 s; read again 4238 MB, disk waits 18445; killed 0, restarts 0; errors none
- turn 5 two: cores busy 3.91, CPU of Valhalla 613 s, MOTIS 73 s; own memory of Valhalla 1699 MB, threads 39, waited for a core: valhalla 113.9 s, motis 18.9 s, geocoder 7.3 s, transit 11.7 s; read again 4077 MB, disk waits 18967; killed 0, restarts 0; errors none

### Whole turns

- turn 1 main: most own memory 1458 MB, most of the container 9216 MB, most threads 38; killed by the kernel: nothing
- turn 6 main: most own memory 1472 MB, most of the container 9216 MB, most threads 37; killed by the kernel: nothing
- turn 2 two: most own memory 1736 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
- turn 5 two: most own memory 1803 MB, most of the container 9216 MB, most threads 39; killed by the kernel: nothing
