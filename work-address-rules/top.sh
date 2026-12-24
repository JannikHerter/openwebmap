#!/bin/bash
# top.sh <region> <"field Sort"> [n] [LOST|both]: the misses of a field, grouped by the places in all three answers
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules/out
awk -F'\t' -v k="$2" -v w="${4:-LOST}" '$1==k && $2~"^"w {o=$3;d=$4;t=$5; for(i=1;i<=1;i++){gsub(/ +ours +[^ ]+ /,"",o)} sub(/^ +ours +/,"",o); sub(/^ +dump +/,"",d); sub(/^ +truth +/,"",t); gsub(/pc=[^ ]*/,"",o); gsub(/pc=[^ ]*/,"",d); sub(/ street=[^=]* /," ",o); sub(/ street=[^=]* /," ",d); split(t,a," [|] "); print "O " o " ~ D " d " ~ T " a[3] " | " a[4]}' $W/$1.miss | sort | uniq -c | sort -rn | head -${3:-8} | cut -c1-360
