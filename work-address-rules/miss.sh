#!/bin/bash
# miss.sh <region> <field> <sort> <how many> [<pattern>]: some of our misses out of out/<region>.miss, first those the dump has right
f=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules/out/$1.miss; t=$(mktemp)
grep -P "^$2 $3\t" $f | cut -f2- > $t; echo "== $1 $2 $3: $(wc -l < $t) misses, $(grep -c ^LOST $t) of them the dump has"
cut -f1 $t | sed -E 's/^(LOST|both).*(\[.*)/\1 \2/' | sort | uniq -c | sort -rn | head -8
grep -E "${5:-.}" $t | shuf --random-source=$f | sort -s -r -k1,1 | head -$4 | tr '\t' '\n' | cut -c1-250; rm $t
