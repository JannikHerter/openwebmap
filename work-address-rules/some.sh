#!/bin/bash
# some.sh <region>…: like eleven.sh for a few samples
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules; cd $W
declare -A C=([lu]=lu [bru]=be [liege]=be [namur]=be [vysocina]=cz [praha]=cz [wien]=at [tirol]=at [wald]=at [kaernten]=at [muehl]=at [eifel]=de [kemper]=fr)
for r in $@; do cp out/$r.score out/$r.before; echo $r:${C[$r]}; done | xargs ./all.sh > out/some.txt || { cat out/build.txt; exit 1; }
grep -E 'error|warning' -A12 out/build.txt; ./diff.sh $@
