# Builds a Luxembourg pack with some options and measures it: lux.sh NAME [BUILD OPTIONS…]
S=$(cd "$(dirname "$0")" && pwd); P=$S/../target-search/release/search-pack; name=$1; shift
$P build --index /home/jannikh/.t3/projects/openwebmap/data/geocoder/index --out $S/$name.pack --bbox 5.7,49.4,6.6,50.2 "$@" 2>/dev/null | tr -s ' '
bash $S/loads.sh $S/$name.pack; bash $S/measure.sh $name $S/$name.pack
