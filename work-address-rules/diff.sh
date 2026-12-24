#!/bin/bash
# diff.sh <region> …: fields that changed since the copies in out/<region>.before by more than 0.05 points: dump, before, now
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules/out
for r in "$@"; do paste -d'|' <(sed '/^which/,$d' $W/$r.before) <(sed '/^which/,$d' $W/$r.score) | awk -F'|' -v r=$r '{split($1,a," +"); n=split($1,a,/ +/); m=split($2,b,/ +/); if($1~/^held/)h="*"; x=a[n];y=b[m]; if(x=="<<")x=a[n-1]; if(y=="<<")y=b[m-1]; d=y-x; if(d>0.05||d<-0.05) printf "%-9s%-2s%-42s → %s %s\n", r,h,substr($1,1,56),y,($2~/<</?"<<":"")}'; done
