#!/bin/bash
# try.sh <region> <cc> <rule=value>…: one line per rule value, our numbers for POIs (seen cells)
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules; r=$1 cc=$2; shift 2
for v in "$@"; do echo "== $v"; $W/cmp.sh $r $cc $v | grep -iE "street|postcode" ; done
