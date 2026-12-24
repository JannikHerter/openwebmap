#!/bin/bash
# go.sh <binary> <requests> <out> [read us]: cold requests from the imitated slow disk, outside Docker (FUSE is only mine)
W=$(cd "$(dirname "$0")" && pwd); cd $W; b=$1; [ -d lib ] || { mkdir lib; docker run --rm -u $(id -u):$(id -g) -v $W:/w valhalla-dev-local:24.04 bash -c 'ldd /w/tools/cold | grep -o "/[^ ]*" | xargs -I{} cp -L {} /w/lib/'; }
mountpoint -q mnt || { OWM_READ_US=${4:-150} setsid bin/slow files mnt -f -o max_threads=40 >slow.log 2>&1 & sleep 1; }
exec lib/ld-linux-x86-64.so.2 --library-path lib tools/$b cfg.json $2 mnt/reads > $3
