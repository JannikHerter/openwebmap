#!/bin/bash
cd "$(dirname "$0")"
(B=load-main ./tight.sh c-main 2 2300M & B=load-pr ./tight.sh c-pr 2 2300M & wait)
for b in city mountain road; do ln -sf ../../long-routes/b2/bicycle-$b.bounds files/; done
for p in 01 02; do ./ask.sh load-main bk.$p ca.$p & ./ask.sh load-pr bk.$p cb.$p & done; wait
for p in 01 02; do paste <(sed '$d' ca.$p) <(sed '$d' cb.$p) | awk -F'\t' '{n++; if($3==$7)s++; else print "OTHER",$0} END{print s+0,"of",n+0,"the same"}'; done
