#!/bin/bash
cd "$(dirname "$0")"
(B=load-ahead OWM_BLOCK=12 ./tight.sh now 5 2300M & B=load-fix OWM_BLOCK=14 ./tight.sh f14 5 2300M & wait)
(B=load-fix OWM_BLOCK=15 ./tight.sh f15 5 2300M & B=load-fix OWM_BLOCK=16 ./tight.sh f16 5 2300M & wait); uptime
