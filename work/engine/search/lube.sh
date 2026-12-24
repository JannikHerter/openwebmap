# LU, BE and what is around them, as a small pack with the writer bin/$2: lube.sh NAME WRITER [BUILD OPTIONS…] → NAME.pack, log/NAME-build.txt (some minutes)
S=$(cd "$(dirname "$0")" && pwd); D=/home/jannikh/.t3/projects/openwebmap/data; n=$1 w=$2; shift 2
systemd-run --user --scope -q -p MemoryMax=3G -p MemorySwapMax=0 -p CPUQuota=200% nice "$S/bin/$w" build --index $D/geocoder/index --out "$S/$n.pack" --bbox 2.5,49.4,6.6,51.6 "$@" > "$S/log/$n-build.txt" 2>&1
grep -E "km,|houses|areas|tree |root|all  " "$S/log/$n-build.txt"
