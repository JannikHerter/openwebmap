#!/bin/bash
# eleven.sh <name>: all eleven samples; the scores before stay in out/<r>.before, the lines go to out/<name>.txt, then what changed
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules; cd $W
R="lu bru liege namur vysocina praha wien tirol wald eifel kemper"
for r in $R; do cp out/$r.score out/$r.before; done
./all.sh lu:lu bru:be liege:be namur:be vysocina:cz praha:cz wien:at tirol:at wald:at eifel:de kemper:fr > out/$1.txt || { cat out/build.txt; exit 1; }
grep error -A12 out/build.txt; ./diff.sh $R
