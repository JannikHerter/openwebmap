#!/usr/bin/env bash
# Builds the Photon search index from the downloaded country dumps.
# All countries are merged into one index. ~55 min for DE + NL + BE + LU (45M docs, ~14k/s).
# Env: PHOTON_HEAP (import heap, default 8g), STALL_S, RETRIES.
set -euo pipefail
# The import needs a bigger heap than serving (the compose default, 1g): `docker compose run`
# below takes JAVA_OPTS from it
export PHOTON_HEAP="${PHOTON_HEAP:-8g}"

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$ROOT/data"
source "$ROOT/scripts/data/regions.sh"

# OSM tags kept for place details in the app
EXTRA_TAGS="name,opening_hours,opening_hours:kitchen,phone,contact:phone,website,contact:website,email,contact:email,website:menu,website:booking,reservation,reservation:website,website:reservation,wheelchair,wheelchair:description,toilets,toilets:wheelchair,cuisine,diet:vegan,diet:vegetarian,diet:gluten_free,takeaway,delivery,outdoor_seating,indoor_seating,internet_access,internet_access:fee,smoking,payment:cash,payment:credit_cards,payment:debit_cards,payment:contactless,brand,operator,brewery,description,wikidata,wikipedia,image,wikimedia_commons,panoramax,panoramax:0,panoramax:1,panoramax:2,panoramax:3,mapillary,level,fee,fee:conditional,charge,charge:conditional,bicycle,motorcar,charging_station:output,socket:type2,socket:type2_cable,socket:type2_combo,socket:chademo,socket:type2:output,socket:type2_combo:output,socket:chademo:output,capacity,stars,rooms,iata,icao"
EXTRA_TAGS+=",maxstay,maxstay:conditional,maxheight:physical,maxheight:conditional,vehicle,motor_vehicle,vehicle:conditional,motor_vehicle:conditional,motorcar:conditional,parking,parking_space,park_ride"
EXTRA_TAGS+=",access,access:conditional,foot,foot:conditional"
EXTRA_TAGS+=",maxheight"
LANGUAGES="de,nl,en,fr"

files=()
for country in "${PHOTON_COUNTRIES[@]}"; do
  files+=("/photon/$(basename "$country").jsonl.zst")
done

# No copy-on-write for the index on btrfs (OpenSearch rewrites segments constantly)
nocow() {
  mkdir -p "$1"
  chattr +C "$1" 2>/dev/null || true
}

# Stall watchdog: progress is logged every few seconds (longest gap in a good run: 7 s).
# On 2026-11-20 an import hung for 35 minutes before failing with bulk timeouts, so we
# abort after STALL_S seconds without output and retry from scratch.
STALL_S="${STALL_S:-180}"
RETRIES="${RETRIES:-1}"
LOG="$DATA/photon/import.log"

run_import() {
  local name="owm-photon-import-$$"
  rm -rf "$DATA/photon/new"
  nocow "$DATA/photon/new"
  # Each dump starts with a header line and a country-info line. We keep them from the
  # first dump only and concatenate the features of all dumps into one stream.
  # (subshell + pipefail: the exit status is the import's, not tee's)
  (set -o pipefail; docker compose -f "$ROOT/infra/docker-compose.yml" run --rm --no-deps -T --name "$name" \
    --entrypoint sh photon -c "
      set -e
      first=1
      { for f in ${files[*]}; do
          if [ \$first = 1 ]; then zstd -dc \"\$f\"; first=0; else zstd -dc \"\$f\" | tail -n +3; fi
        done; } | java \$JAVA_OPTS -jar /opt/photon.jar import \
          -import-file - -data-dir /photon/new -languages $LANGUAGES -extra-tags $EXTRA_TAGS
    " 2>&1 | tee "$LOG") &
  local pid=$! last=-1 idle=0 size
  while kill -0 "$pid" 2>/dev/null; do
    sleep 15
    size=$(stat -c %s "$LOG" 2>/dev/null || echo 0)
    if [[ "$size" == "$last" ]]; then idle=$((idle + 15)); else idle=0; last=$size; fi
    if ((idle >= STALL_S)); then
      echo "!! no import progress for ${STALL_S}s — killing the import" >&2
      docker kill "$name" >/dev/null 2>&1 || true
      wait "$pid" 2>/dev/null || true
      return 1
    fi
  done
  wait "$pid"
}

attempt=0
until run_import; do
  attempt=$((attempt + 1))
  if ((attempt > RETRIES)); then
    echo "Photon import failed (see $LOG)" >&2
    rm -rf "$DATA/photon/new"
    exit 1
  fi
  echo "==> retrying the Photon import ($attempt/$RETRIES)"
done

# swap the new index in atomically
rm -rf "$DATA/photon/photon_data.old"
[[ -d "$DATA/photon/photon_data" ]] && mv "$DATA/photon/photon_data" "$DATA/photon/photon_data.old"
mv "$DATA/photon/new/photon_data" "$DATA/photon/photon_data"
rm -rf "$DATA/photon/new"
# a running Photon still has the old (now moved) index open: restart it on the new one
if [[ -n "$(docker compose -f "$ROOT/infra/docker-compose.yml" ps -q photon 2>/dev/null)" ]]; then
  docker compose -f "$ROOT/infra/docker-compose.yml" restart photon
fi
rm -rf "$DATA/photon/photon_data.old"
echo "Photon index ready."
