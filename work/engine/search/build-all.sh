# Builds the pack of the 7 countries with bin/all-build over all.pack (20 to 35 minutes, at most 3 GB of RAM). From the repo's root:
#   scripts/dev/heavy-lock.sh --profile research --max-hold 90 -- bash build-all.sh [build options]
# OUT=NAME: another name than all. The result is in log/$OUT-build.txt once it is complete.
S=$(cd "$(dirname "$0")" && pwd); OUT=${OUT:-all}; D=/home/jannikh/.t3/projects/openwebmap/data
rm -f "$S/$OUT.pack"
systemd-run --user --scope -q -p MemoryMax=3G -p MemorySwapMax=0 -p CPUQuota=200% \
  nice "$S/bin/all-build" build --index $D/geocoder/index --out "$S/$OUT.pack" "$@" > "$S/log/$OUT-build.part" 2>&1 || { tail -5 "$S/log/$OUT-build.part"; exit 1; }
mv "$S/log/$OUT-build.part" "$S/log/$OUT-build.txt"
