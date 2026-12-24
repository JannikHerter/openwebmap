#!/bin/bash
# fit.sh "<region:cc> …" <rule=v,v> …: the street and postcode columns of `fit` for several samples, two at a time
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules; R=$1; shift; export COLS W ARGS="$*"
$W/run.sh 2>&1 | grep -A12 "^error" && exit 1
printf '%s\n' $R | tr : ' ' | xargs -P2 -L1 bash -c '$W/target/release/address-lab fit $W/registers/$0.tsv $W/osm/$0 $1 $W/out/$0.slim $ARGS | grep -oE "^[^ ]+|(${COLS:-[HP](street|postcod)}) +[0-9.]+" | tr "\n" " " | sed -E "s/ ([a-z_]+=)/\n\1/g" | sed "s/^/$0 /"; echo'
