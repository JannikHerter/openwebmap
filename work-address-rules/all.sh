#!/bin/bash
# all.sh: builds, then scores all samples two at a time, one line per field: dump → ours, "<<" where the dump is better
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules; cd $W
LINES_MAX=40 $W/run.sh > $W/out/build.txt 2>&1; grep -q "^error" out/build.txt && { cat out/build.txt; exit 1; }
one() { ./cmp.sh $1 $2 > out/$1.score; awk -v r=$1 '/^held/{h="*"} /^which/{exit} NF>=5&&$1!="seen"&&$1!="held"{f=$0; printf "%-9s%s %s\n", r, h, f}' out/$1.score; }
export -f one; printf '%s\n' ${@:-lu:lu vysocina:cz bru:be} | tr : ' ' | xargs -P3 -L1 bash -c 'one $0 $1'
