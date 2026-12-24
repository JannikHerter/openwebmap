#!/bin/bash
# cmp.sh <region> <cc> [<rule=value>…]: scores a sample; misses go to out/<region>.miss. The dump is made small once (out/<region>.slim)
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules; r=$1 cc=$2; shift 2; $W/slim.sh $r
$W/target/release/address-lab compare $W/registers/$r.tsv $W/osm/$r $cc $W/out/$r.slim $W/out/$r.miss "$@" 2>$W/out/$r.err || tail -n3 $W/out/$r.err
