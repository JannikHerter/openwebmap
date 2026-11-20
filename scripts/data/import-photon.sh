#!/usr/bin/env bash
# Builds the Photon search index from the downloaded country dumps.
# All countries are merged into one index. Takes ~20-40 min for Germany + Netherlands.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$ROOT/data"
source "$ROOT/scripts/data/regions.sh"

# OSM tags kept for place details in the app
EXTRA_TAGS="opening_hours,opening_hours:kitchen,phone,contact:phone,website,contact:website,email,contact:email,website:menu,reservation,wheelchair,wheelchair:description,toilets,toilets:wheelchair,cuisine,diet:vegan,diet:vegetarian,diet:gluten_free,takeaway,delivery,outdoor_seating,indoor_seating,internet_access,internet_access:fee,smoking,payment:cash,payment:credit_cards,payment:debit_cards,payment:contactless,brand,operator,brewery,description,wikidata,wikipedia,image,wikimedia_commons,panoramax,mapillary,level,fee,charging_station:output,socket:type2,socket:type2_combo,capacity,stars,rooms"
LANGUAGES="de,nl,en,fr"

files=()
for country in "${PHOTON_COUNTRIES[@]}"; do
  files+=("/photon/$(basename "$country").jsonl.zst")
done

# Each dump starts with a header line and a country-info line. We keep them from the first
# dump only and concatenate the features of all dumps into one stream.
rm -rf "$DATA/photon/new"
docker compose -f "$ROOT/infra/docker-compose.yml" run --rm --no-deps -T \
  --entrypoint sh photon -c "
    set -e
    first=1
    { for f in ${files[*]}; do
        if [ \$first = 1 ]; then zstd -dc \"\$f\"; first=0; else zstd -dc \"\$f\" | tail -n +3; fi
      done; } | java \$JAVA_OPTS -jar /opt/photon.jar import \
        -import-file - -data-dir /photon/new -languages $LANGUAGES -extra-tags $EXTRA_TAGS
  "
# swap the new index in atomically
rm -rf "$DATA/photon/photon_data.old"
[[ -d "$DATA/photon/photon_data" ]] && mv "$DATA/photon/photon_data" "$DATA/photon/photon_data.old"
mv "$DATA/photon/new/photon_data" "$DATA/photon/photon_data"
rm -rf "$DATA/photon/new" "$DATA/photon/photon_data.old"
echo "Photon index ready. Restart with: docker compose -f infra/docker-compose.yml restart photon"
