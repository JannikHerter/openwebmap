#!/bin/bash
# after a change of reach or felt: scores of the eleven samples, pieces, and moved borders
W=$(dirname "$(readlink -f "$0")"); L=$W/target/release/address-lab
$W/eleven.sh moved; echo "== pieces"
for r in lu:lu:12000 wald:at:9000; do IFS=: read n c m <<< $r; echo $n; $L pieces $W/osm/$n $c $m | tail -3 | cut -c1-600; done
echo "== moves"
for r in bru:be:3 wald:at:3 vysocina:cz:3 namur:be:3 eifel:de:3 kemper:fr:3; do IFS=: read n c m <<< $r; echo $n; $L moves $W/osm/$n $c $m | cut -c1-600 | tail -12; done
echo finished
