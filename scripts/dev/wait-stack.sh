#!/usr/bin/env bash
# Waits until the Docker stack (or the named services of it) is ready: each container runs,
# is healthy where it has a healthcheck, and answers a real request through the gateway (a
# route, a search, a transit plan …), as the web app and the e2e tests ask.
#
#   scripts/dev/wait-stack.sh [service …] [--timeout S] [--interval S]
#
# Without names: every service of the stack that has a container, except ones stopped for a
# while (exited longer than a minute ago: a profile not started, like photon), plus the
# gateway. A container that is restarting or starting counts. Works from any worktree: the containers are found by their compose project
# (OWM_COMPOSE_PROJECT, default openwebmap), not by this checkout's infra/. Starts nothing.
# traffic and places may be dev processes on the host (TRAFFIC_UPSTREAM/PLACES_UPSTREAM in
# infra/.env): named without a container, only the gateway request is checked.
# Fails at once (exit 2, with the container's last log lines) when a named container doesn't
# exist or is unhealthy, or has stayed exited for 15 s (not just a restart's moment).
# --timeout: default 600 s.
# Environment: OWM_GATEWAY_URL (http://127.0.0.1:8080), HEALTH_QUERY (Berlin), HEALTH_FROM /
# HEALTH_TO (lat,lon; Berlin Hbf / Potsdam Hbf), as scripts/monitor/check.sh.
# Ready, it adds a notice when the stack runs code older than origin/main, or of unknown
# version (scripts/dev/stack-version.sh; a warning, the exit status stays 0).
# Exit status: 0 ready, 1 timed out, 2 failed for sure, 64 wrong usage (scripts/dev/lib/wait.sh).
set -uo pipefail
# shellcheck source-path=SCRIPTDIR source=lib/wait.sh
source "$(dirname "$0")/lib/wait.sh"
USAGE="wait-stack.sh [service …] [--timeout S] [--interval S]"
WAIT_TIMEOUT=600

GATEWAY="${OWM_GATEWAY_URL:-http://127.0.0.1:8080}"
PROJECT="${OWM_COMPOSE_PROJECT:-openwebmap}"
FROM="${HEALTH_FROM:-52.5251,13.3694}" TO="${HEALTH_TO:-52.3916,13.0670}"

services=()
while (($#)); do
  case $1 in
    -*) common_option "$1" "${2:-}" || usage_error "unknown option $1" && shift ;;
    *) services+=("$1") ;;
  esac
  shift
done
command -v docker >/dev/null || usage_error "docker isn't on PATH"

# service <tab> container name <tab> state <tab> status, one line per container
containers() {
  timeout "$(probe_time 20)" docker ps -a --filter "label=com.docker.compose.project=$PROJECT" \
    --format '{{.Label "com.docker.compose.service"}}	{{.Names}}	{{.State}}	{{.Status}}'
}

wait_start
# docker ps cut off by its time limit (exit 124): ask again until the deadline
until list="$(containers)"; do
  rc=$?
  ((rc == 124)) || { echo "failed: docker ps fails (exit $rc)"; exit 2; }
  ((SECONDS >= WAIT_DEADLINE)) && { echo "timed out after ${WAIT_TIMEOUT}s: docker ps doesn't answer"; exit 1; }
done
if ((${#services[@]} == 0)); then
  # docker's status of a container that stopped less than a minute ago: "Exited (1) 5 seconds ago"
  mapfile -t services < <(awk -F'\t' '$1 != "" && (($3 != "exited" && $3 != "dead") || $4 ~ / seconds? ago$/) { print $1 }' <<<"$list" | sort -u)
  ((${#services[@]})) || {
    echo "failed: no container of the compose project '$PROJECT' runs (pnpm infra:up in the main checkout)"
    exit 2
  }
  [[ " ${services[*]} " == *" gateway "* ]] || services+=(gateway)
fi

get() { curl -fsS --max-time "$(probe_time 20)" "$@" 2>/dev/null; }
# has <regex> <curl args …>: the whole answer arrived and contains regex (no grep -q in a
# pipe: it could close the pipe before curl is done, and pipefail would count that)
has() {
  local body
  body="$(get "${@:2}")" && grep -qE -- "$1" <<<"$body"
}

# answers <service>: one real request through the gateway; services without one: true
answers() {
  case $1 in
    valhalla)
      has '"trip"' -H 'content-type: application/json' \
        -d "{\"locations\":[{\"lat\":${FROM%,*},\"lon\":${FROM#*,}},{\"lat\":${TO%,*},\"lon\":${TO#*,}}],\"costing\":\"auto\"}" \
        "$GATEWAY/api/route/route"
      ;;
    geocoder | photon) has '"features":\[\{' "$GATEWAY/api/search/api?q=${HEALTH_QUERY:-Berlin}&limit=1" ;;
    # MOTIS itself: its health (the gateway sends the plan to the transit service)
    motis) get "$GATEWAY/api/transit/v1/health" >/dev/null ;;
    transit)
      has '"itineraries":\[\{' --max-time "$(probe_time 30)" "$GATEWAY/api/transit/v6/plan?fromPlace=$FROM&toPlace=$TO"
      ;;
    places) has '"ok":true' "$GATEWAY/api/places/health" ;;
    traffic) has '"sources"' "$GATEWAY/api/traffic/v1/sources" ;;
    # any answer, even an error page: Caddy is up
    gateway) [[ "$(curl -s --max-time "$(probe_time 10)" -o /dev/null -w '%{http_code}' "$GATEWAY/")" != 000 ]] ;;
    *) true ;;
  esac
}

request_of() {
  case $1 in
    valhalla) echo "no route through the gateway yet" ;;
    geocoder | photon) echo "no search result through the gateway yet" ;;
    motis) echo "MOTIS doesn't answer through the gateway yet" ;;
    transit) echo "no transit plan through the gateway yet" ;;
    places | traffic) echo "$GATEWAY/api/$1/ doesn't answer yet" ;;
    gateway) echo "$GATEWAY doesn't answer yet" ;;
  esac
}

# when a service was first seen exited (a `docker restart` passes through that state)
declare -A exited_since=()
EXITED_GRACE="${OWM_WAIT_EXITED_GRACE:-15}"

# check_one <service>: RESULT="" ready, or what it waits for; returns 2 (STATE, DETAIL set)
# when it failed for sure
check_one() {
  local svc=$1 row name state status
  RESULT=""
  row="$(awk -F'\t' -v s="$svc" '$1 == s' <<<"$list" | head -n 1)"
  if [[ -z $row ]]; then
    if [[ $svc != traffic && $svc != places ]]; then
      STATE="$svc: no container in the compose project '$PROJECT'"
      DETAIL="$(cut -f 1,3,4 <<<"$list")"
      return 2
    fi
  else
    IFS=$'\t' read -r _ name state status <<<"$row"
    [[ $state == exited || $state == dead ]] || unset "exited_since[$svc]"
    case $state in
      exited | dead)
        : "${exited_since[$svc]:=$SECONDS}"
        if ((SECONDS - exited_since[$svc] >= EXITED_GRACE)); then
          STATE="$svc has stopped ($status)"
          DETAIL="$(timeout "$(probe_time 10)" docker logs --tail 20 "$name" 2>&1)"
          return 2
        fi
        RESULT="$svc: $state"
        return 0
        ;;
      running) ;;
      *)
        RESULT="$svc: $state"
        return 0
        ;;
    esac
    # (the archive says so when it is full: nothing that anybody waits for, or rolls back)
    if [[ $status == *"(unhealthy)"* && $svc != archive ]]; then
      STATE="$svc is unhealthy ($status)"
      DETAIL="$(timeout "$(probe_time 10)" docker logs --tail 20 "$name" 2>&1)"
      return 2
    fi
    if [[ $status == *"(health: starting)"* ]]; then
      RESULT="$svc: health check starting"
      return 0
    fi
  fi
  answers "$svc" || RESULT="$svc: $(request_of "$svc")"
}

# each service's RESULT in the last check that got to it
declare -A last=()

check() {
  local svc result joined skipped="" waiting=() ready=()
  list="$(containers)" || { STATE="docker ps doesn't answer"; return 1; }
  for svc in "${services[@]}"; do
    # past the deadline: no more requests; the service's state from the check before
    if out_of_time; then
      skipped=1
      result="${last[$svc]-$svc: not checked, out of time}"
    else
      check_one "$svc" || return 2
      result=$RESULT
      last[$svc]=$result
    fi
    if [[ -z $result ]]; then ready+=("$svc"); else waiting+=("$result"); fi
  done
  if ((${#waiting[@]})) || [[ -n $skipped ]]; then
    printf -v joined '%s; ' "${waiting[@]}"
    STATE="${joined%; }${ready[*]:+; ready: ${ready[*]}}"
    STATE="${STATE#; }"
    return 1
  fi
  STATE="${ready[*]}"
}

# Ready, but maybe on old code: a notice when the stack is behind origin/main (stack-version.sh)
on_ready() {
  # shellcheck source-path=SCRIPTDIR source=lib/stack.sh
  source "$(dirname "$0")/lib/stack.sh"
  stack_notice "$(dirname "$0")" 2>&1
}

wait_until "the stack"
