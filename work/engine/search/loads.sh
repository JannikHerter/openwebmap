# What each round trip of some searches loads: loads.sh PACK [LIMITS…]
P=$(dirname "$0")/../target-search/ask/release/search-pack; pack=$1; shift
for q in "l" "lux" "rue de luxembourg esch" "cafe de paris"; do echo "== $q"; $P ask --pack $pack "$@" "/api?q=$(echo "$q" | sed 's/ /%20/g')&lon=6.13&lat=49.61&zoom=14&limit=8" | grep -E "load|Traffic" | cut -c1-150; done
