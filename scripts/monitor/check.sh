#!/usr/bin/env bash
# Checks the public site the way a visitor uses it, plus the box itself, and reports the
# result to a Healthchecks-style ping URL (healthchecks.io or a self-hosted Healthchecks):
# the URL on success, <URL>/fail with the reasons otherwise. That service alerts on a failure
# and also when no report comes at all (box down, hung, offline). Run every 5 min by the
# systemd user timer from scripts/monitor/install.sh (docs/hosting.md#monitoring).
#
#   scripts/monitor/check.sh          check, print, report (MONITOR_PING_URL)
#   scripts/monitor/check.sh dry      check and print only
#   OWM_SITE=… scripts/monitor/check.sh outside   only what a visitor sees, from another computer
#            (.github/workflows/outside-check.yml, docs/hosting.md#a-look-from-outside)
#
# Each check's time is in the report. One that takes longer than MONITOR_SLOW_S (5 s; the transit
# plan MONITOR_SLOW_TRANSIT_S, 10 s) fails like one without an answer.
#
# With MONITOR_RESTARTS=<per hour> it also restarts a service that hangs, before it checks
# (scripts/monitor/restart.py, docs/hosting.md#restarting-what-hangs).
#
# Settings: ~/.config/openwebmap/monitor.env (MONITOR_PING_URL=…); the site from OWM_SITE in
# infra/.env. A check that fails is tried once more after 30 s before it counts: the daily
# timetable swap restarts MOTIS for ~20 s.
#
# Data feeds that are too old (scripts/monitor/feeds.py) are in the report too, but aren't a
# failed check: the site works. They go to a ping URL of their own, FEEDS_PING_URL.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONF="${MONITOR_CONF:-$HOME/.config/openwebmap/monitor.env}"
# shellcheck disable=SC1090
[[ -f $CONF ]] && source "$CONF"
SITE="${OWM_SITE:-$(sed -n 's/^OWM_SITE=//p' "$ROOT/infra/.env" 2>/dev/null | tail -n 1 | tr -d "\"'")}"
[[ -n $SITE ]] || { echo "no site: OWM_SITE in infra/.env" >&2; exit 1; }
BASE="https://$SITE"
DISK_MAX="${MONITOR_DISK_MAX:-85}"     # % of / in use
CERT_MIN_DAYS="${MONITOR_CERT_DAYS:-14}" # Caddy renews 30 days before expiry
SLOW_S="${MONITOR_SLOW_S:-5}" SLOW_TRANSIT_S="${MONITOR_SLOW_TRANSIT_S:-10}"
STATE_DIR="${MONITOR_STATE_DIR:-$HOME/.local/state/openwebmap}"
FEEDS_STATE="$STATE_DIR/feeds.json" RESTART_STATE="$STATE_DIR/restarts.json"
PROJECT="${MONITOR_PROJECT:-openwebmap}" # (another one: for a trial)
MODE="${1:-}"
# Berlin Hbf → Potsdam Hbf, as swap-staged.sh checks
FROM="${HEALTH_FROM:-52.5251,13.3694}" TO="${HEALTH_TO:-52.3916,13.0670}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# (a little over the limit, to see how late an answer is. All of them hanging, twice, has to fit
# into the service's TimeoutStartSec)
get() { curl -fsS --max-time $((SLOW_S + 5)) "$@"; }

# each check prints one line of detail and returns 0/1
check_page() { get "$BASE/" | grep '<title>' >/dev/null && echo "ok"; }
check_search() { get "$BASE/api/search/api?q=Berlin&limit=1" | grep '"features":\[{' >/dev/null && echo "ok"; }
check_route() {
  local lat1=${FROM%,*} lon1=${FROM#*,} lat2=${TO%,*} lon2=${TO#*,}
  get -H 'content-type: application/json' \
    -d "{\"locations\":[{\"lat\":$lat1,\"lon\":$lon1},{\"lat\":$lat2,\"lon\":$lon2}],\"costing\":\"auto\"}" \
    "$BASE/api/route/route" | grep '"trip"' >/dev/null && echo "ok"
}
check_transit() { get --max-time $((SLOW_TRANSIT_S + 5)) "$BASE/api/transit/v6/plan?fromPlace=$FROM&toPlace=$TO" | grep '"itineraries":\[{' >/dev/null && echo "ok"; }
check_places() { get "$BASE/api/places/health" | grep '"ok":true' >/dev/null && echo "ok"; }
# the basemap, and the road shields' tiles built from it (without them the web map has none)
check_tiles() {
  local zones="$ROOT/data/tiles/lez.geojson"
  # an old script replaced the zones, but the gateway sends most clients the copy
  if [[ -f $zones.br && $zones.br -ot $zones ]]; then
    echo "lez.geojson.br is older than lez.geojson: delete it" && return 1
  fi
  [[ "$(get -r 0-6 "$BASE/tiles/basemap.pmtiles")" == PMTiles ]] &&
    [[ "$(get -r 0-6 "$BASE/tiles/shields.pmtiles")" == PMTiles ]] && echo "ok"
}
check_traffic() {
  # fails only when no feed got through for 15 min (the service is stuck); single feeds
  # that are down are listed, but they're the publishers' business
  get "$BASE/api/traffic/v1/sources" >"$TMP/sources.json" || return 1
  python3 -I - "$TMP/sources.json" <<'PY'
import json, sys, time
from datetime import datetime
now = time.time()
def age(s):
    return now - datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() if s else None
src = json.load(open(sys.argv[1]))["sources"]
ages = {s["id"]: age(s.get("lastSuccessAt")) for s in src}
fresh = [i for i, a in ages.items() if a is not None and a < 900]
stale = sorted(i for i, s in zip(ages, src)
               if ages[i] is None or ages[i] > max(3 * s.get("pollIntervalS", 300), 1800))
print(f"{len(fresh)}/{len(src)} feeds fresh" + (f", stale: {' '.join(stale)}" if stale else ""))
sys.exit(0 if fresh else 1)
PY
}
check_cert() {
  local end days
  end="$(timeout 10 openssl s_client -connect "$SITE:443" -servername "$SITE" </dev/null 2>/dev/null |
    openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)" || return 1
  [[ -n $end ]] || { echo "no certificate"; return 1; }
  days=$(( ($(date -d "$end" +%s) - $(date +%s)) / 86400 ))
  echo "$days days left"
  (( days >= CERT_MIN_DAYS ))
}
check_disk() {
  local used
  used="$(df --output=pcent / | tail -n 1 | tr -dc 0-9)"
  echo "$used % used ($(df -h --output=avail / | tail -n 1 | tr -d ' ') free)"
  (( used < DISK_MAX ))
}
check_containers() {
  # every container of the compose project runs and none is unhealthy
  local bad
  bad="$(timeout 10 docker ps -a --filter label=com.docker.compose.project="$PROJECT" \
    --format '{{.Label "com.docker.compose.service"}} {{.State}} {{.Status}}' |
    awk '/\(unhealthy\)/ { $2 = "unhealthy" } $2 != "running" { print $1 " " $2 }' | sort | paste -sd, -)" || return 1
  [[ -z $bad ]] && { echo "all running"; return 0; }
  echo "$bad"
  return 1
}


# Age of the monthly data (map, routing graph, search index: the build's file times, which
# the transfer keeps). Not a check: while the oldest is under MONITOR_DATA_MAX_DAYS (35), it
# pings DATA_PING_URL, so that service's "no ping for a day" becomes the reminder to update.
data_age() {
  local now oldest=0 out=() name path t d
  now=$(date +%s)
  for name in map:tiles/basemap.pmtiles routing:valhalla/valhalla_tiles.tar search:geocoder/index; do
    path="$ROOT/data/${name#*:}"
    # (-L: the graph can be a link to its packed copy)
    t="$(stat -Lc %Y "$path" 2>/dev/null)" || { out+=("${name%%:*} missing"); oldest=99999; continue; }
    d=$(( (now - t) / 86400 ))
    out+=("${name%%:*} ${d} d")
    (( d > oldest )) && oldest=$d
  done
  DATA_DETAIL="${out[*]}"
  DATA_OLDEST=$oldest
}

# Which data feeds of the services are too old. Not a check either: feeds.py's report goes to
# FEEDS_PING_URL (below), so that a dead feed is a mail of its own and doesn't hide an outage.
feeds_age() {
  local s asks=()
  for s in traffic places transit; do
    get "$BASE/api/$s/v1/sources" >"$TMP/$s.json" 2>/dev/null &
    asks+=($!)
  done
  wait "${asks[@]}"
  python3 -I "$ROOT/scripts/monitor/feeds.py" "$FEEDS_STATE" "$TMP/feeds-state" \
    traffic="$TMP/traffic.json" places="$TMP/places.json" transit="$TMP/transit.json" \
    >"$TMP/feeds" 2>&1
  FEEDS_RESULT=$?
}

CHECKS=(page search route transit places tiles traffic cert)
[[ $MODE == outside ]] || CHECKS+=(disk containers)
declare -A detail took
failed=()
run_check() { # name → $TMP/<name>.{detail,ms}, 0/1
  local out rc start=${EPOCHREALTIME//[.,]/} ms limit=$SLOW_S
  out="$("check_$1" 2>&1)"
  rc=$?
  ms=$(((${EPOCHREALTIME//[.,]/} - start) / 1000))
  case $1 in cert | disk | containers) limit=0 ;; transit) limit=$SLOW_TRANSIT_S ;; esac
  if ((rc == 0 && limit && ms > limit * 1000)); then
    out="slow: over $limit s ($out)"
    rc=1
  fi
  echo "${out//$'\n'/ }" >"$TMP/$1.detail"
  echo "$ms" >"$TMP/$1.ms"
  return $rc
}
result() { # name → detail[name], took[name]
  detail[$1]="$(<"$TMP/$1.detail")"
  took[$1]="$(awk '{ printf "%.1f s", $1 / 1000 }' "$TMP/$1.ms")"
}

# First, so that the checks below show whether it helped
restarted=0
if [[ $MODE != outside ]]; then
  restarts="${MONITOR_RESTARTS:-0}"
  # never without telling
  [[ -n ${MONITOR_PING_URL:-} ]] || restarts=0
  dry=()
  [[ $MODE != dry ]] || dry=(dry)
  detail[restart]="$(python3 -I "$ROOT/scripts/monitor/restart.py" run "$PROJECT" "$ROOT/data" \
    "$RESTART_STATE" "$restarts" "${dry[@]}" 2>&1)" || restarted=$?
  restarts_until=${EPOCHREALTIME/,/.} # (some languages write a comma)
fi

# one after the other, so that they don't slow each other down
for c in "${CHECKS[@]}"; do
  run_check "$c" || failed+=("$c")
  result "$c"
done
if [[ ${#failed[@]} -gt 0 ]]; then
  sleep "${MONITOR_RETRY_S:-30}"
  again=() asked=()
  for c in "${failed[@]}"; do run_check "$c" & asked+=($!); done
  for i in "${!failed[@]}"; do
    c=${failed[i]}
    first="first try ${took[$c]}: ${detail[$c]:-no answer}"
    wait "${asked[i]}" || again+=("$c")
    result "$c"
    detail[$c]+=" ($first)"
  done
  failed=("${again[@]}")
fi
# (an error of its own only counts when it is switched on)
if [[ $restarted == 3 || ($restarted != 0 && $restarts != 0) ]]; then failed+=(restart); fi

[[ $MODE == outside ]] || feeds_age
{
  if [[ ${#failed[@]} -eq 0 ]]; then echo "OK $SITE"; else echo "FAILED $SITE: ${failed[*]}"; fi
  for c in "${CHECKS[@]}"; do
    s=ok
    [[ " ${failed[*]} " == *" $c "* ]] && s=FAIL
    printf '%-4s %-10s %6s  %s\n' "$s" "$c" "${took[$c]}" "${detail[$c]:-}"
  done
  if [[ $MODE != outside ]]; then
    s=ok
    [[ " ${failed[*]} " == *" restart "* ]] && s=FAIL
    printf '%-4s %-10s %6s  %s\n' "$s" restart "" "${detail[restart]}"
    data_age
    echo "data: $DATA_DETAIL old (update due from ${MONITOR_DATA_MAX_DAYS:-35} d)"
    echo "$DATA_OLDEST" >"$TMP/data-oldest"
    cat "$TMP/feeds"
    [[ -f /var/run/reboot-required ]] && echo "note: a reboot is pending (/var/run/reboot-required)"
  fi
} | tee "$TMP/report"

if [[ $MODE != dry ]]; then
  if [[ -z ${MONITOR_PING_URL:-} ]]; then
    echo "MONITOR_PING_URL not set in $CONF: not reported" >&2
  else
    suffix=""
    [[ ${#failed[@]} -gt 0 ]] && suffix=/fail
    ping_site() { # suffix
      curl -fsS --max-time 10 --retry 3 -o /dev/null --data-binary @"$TMP/report" "${MONITOR_PING_URL%/}$1"
    }
    # A restart is a mail of its own. The ping service mails when a check changes, and this one
    # is down already since the service hangs: up first
    if ((restarted == 3)) && ! ping_site ""; then
      echo "could not report the restart to the ping URL" >&2
    elif ! ping_site "$suffix"; then
      echo "could not report to the ping URL" >&2
    elif ((restarted == 3)); then
      python3 -I "$ROOT/scripts/monitor/restart.py" reported "$RESTART_STATE" "$restarts_until"
    fi
  fi
  [[ $MODE != outside ]] || exit $((${#failed[@]} > 0))
  if [[ -n ${DATA_PING_URL:-} ]] && (( $(cat "$TMP/data-oldest") < ${MONITOR_DATA_MAX_DAYS:-35} )); then
    curl -fsS --max-time 10 --retry 3 -o /dev/null --data-binary @"$TMP/report" \
      "${DATA_PING_URL%/}" || echo "could not report to the data ping URL" >&2
  fi
  ping_feeds() { # suffix
    curl -fsS --max-time 10 --retry 3 -o /dev/null --data-binary @"$TMP/feeds" "${FEEDS_PING_URL%/}$1"
  }
  # the new state only once the report has arrived: else the next run reports the same again
  reported=1
  if [[ -n ${FEEDS_PING_URL:-} ]]; then
    case $FEEDS_RESULT in
      0) ping_feeds "" ;;
      3) ping_feeds /fail ;;
      # the ping service mails when a check changes, and this one is down already: up first
      4) ping_feeds "" && ping_feeds /fail ;;
      *) false ;;
    esac || { reported=0; echo "could not report to the feeds ping URL" >&2; }
  fi
  if (( reported )) && [[ -f $TMP/feeds-state ]]; then
    mkdir -p "${FEEDS_STATE%/*}" && mv "$TMP/feeds-state" "$FEEDS_STATE"
  fi
fi
[[ ${#failed[@]} -eq 0 ]]
