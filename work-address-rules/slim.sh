#!/bin/bash
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules; r=$1; s=$W/samples/$r.jsonl.zst; [ -f $s ] || s=$W/dumps/$r.jsonl
[ $W/out/$r.slim -nt $s ] || { { [ $s = $W/dumps/$r.jsonl ] && cat $s || zstd -dc $s; } | $W/target/release/address-lab slim - > $W/out/$r.slim.tmp && mv $W/out/$r.slim.tmp $W/out/$r.slim; }
