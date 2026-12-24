#!/bin/bash
cd "$(dirname "$0")"; export OWM_BLOCK=15
(B=load-ahead ./tight.sh g-now 2 2300M & B=load-fix ./tight.sh g-fix 2 2300M & wait)
(B=load-fix RA=32 ./tight.sh g-32 2 2300M & B=load-fix RA=16 ./tight.sh g-16 2 2300M & wait); uptime
