#!/usr/bin/env bash
# Waits until a URL answers with 2xx (and its body matches, if asked): a dev server (Vite,
# `pnpm dev:traffic`, `vite preview`) started in the background.
#
#   scripts/dev/wait-http.sh <url> [--match <regex>] [--insecure] [--timeout S] [--interval S]
#
# --match: an extended regex (grep -E) the body must contain. --insecure: accept a certificate
# curl doesn't trust (Caddy's `tls internal`, scripts/dev/bench-gateway.sh). --timeout: default 120 s.
# Exit status: 0 ready, 1 timed out, 64 wrong usage (scripts/dev/lib/wait.sh). Start it with
# run_in_background or Monitor (docs/development.md#waiting).
set -uo pipefail
# shellcheck source-path=SCRIPTDIR source=lib/wait.sh
source "$(dirname "$0")/lib/wait.sh"
USAGE="wait-http.sh <url> [--match <regex>] [--insecure] [--timeout S] [--interval S]"
WAIT_TIMEOUT=120

url="" match="" insecure=()
while (($#)); do
  case $1 in
    --match) match=${2:-} && shift ;;
    --insecure) insecure=(--insecure) ;;
    -*) common_option "$1" "${2:-}" || usage_error "unknown option $1" && shift ;;
    *) [[ -z $url ]] || usage_error "one URL only" && url=$1 ;;
  esac
  shift
done
[[ -n $url ]] || usage_error "no URL"

body="$(mktemp)" err="$(mktemp)"
trap 'rm -f "$body" "$err"' EXIT

check() {
  local code rc=0
  code="$(curl -sS "${insecure[@]}" --max-time "$(probe_time 5)" -o "$body" -w '%{http_code}' "$url" 2>"$err")" || rc=$?
  if [[ $code == 000 ]]; then
    STATE="not reachable ($(tail -n 1 "$err"))"
    return 1
  fi
  # an answer that broke off (a timeout during the body, a reset): not ready
  if ((rc != 0)); then
    STATE="HTTP $code, but the answer broke off ($(tail -n 1 "$err"))"
    return 1
  fi
  if [[ $code != 2?? ]]; then
    STATE="HTTP $code"
    return 1
  fi
  if [[ -n $match ]] && ! grep -qE -- "$match" "$body"; then
    STATE="HTTP $code, but the body doesn't match /$match/"
    return 1
  fi
  STATE="HTTP $code"
}

wait_until "$url"
