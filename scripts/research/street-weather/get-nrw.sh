#!/usr/bin/env bash
# get.sh <x0> <y0> <x1> <y1>   surface and ground tiles (km, UTM32) -> nrw/dom1, nrw/dgm1
cd "$(dirname "$0")"; B=https://www.opengeodata.nrw.de/produkte/geobasis/hm
for k in dom1 dgm1; do mkdir -p $k; for ((x=$1;x<=$3;x++)); do for ((y=$2;y<=$4;y++)); do
  f=$(grep -oE "${k}_32_${x}_${y}_1_nw_[0-9]+\.tif" ${k}_tiff.json | head -1); [[ -n $f && ! -s $k/$f ]] && echo "$k/$f $B/${k}_tiff/${k}_tiff/$f"
done; done; done | xargs -P 3 -L1 sh -c 'curl -sf --retry 3 -m 60 -o $0.part $1 && mv $0.part $0'
ls dom1 | wc -l; ls dgm1 | wc -l
