#!/bin/bash
# unpack.sh <name> …: the samples from the runner: register and store
W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules; cd $W
for n in "$@"; do zstd -dqf samples/$n.tsv.zst -o registers/$n.tsv; rm -rf osm/$n; target/release/owm-living build samples/$n.osm.pbf osm/$n 2 | tail -1; done; ls -d osm/*
