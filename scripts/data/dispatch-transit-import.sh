#!/usr/bin/env bash
# Starts the transit import workflow (.github/workflows/transit-import.yml) on main through
# GitHub's API (workflow_dispatch, with if_due: the run imports only if no run uploaded since
# 05:00 UTC). The box's timer owm-transit-dispatch.timer runs this at the workflow's schedule
# times: GitHub's own scheduler started none of them on 2026-12-11 and 2026-12-12
# (docs/hosting.md#transit-imports-from-github-actions).
#
#   scripts/data/dispatch-transit-import.sh
#
# Settings: ~/.config/openwebmap/transit-dispatch.env (mode 600, TRANSIT_DISPATCH_CONF
# overrides the path):
#   TRANSIT_DISPATCH_TOKEN=github_pat_…   fine-grained, this repository only, Actions: read
#                                         and write
#   TRANSIT_DISPATCH_REPO=owner/repo      optional; else from the checkout's origin
#   TRANSIT_DISPATCH_REF=main             optional; another branch imports without uploading
# Exit 0 once GitHub accepted the dispatch (the run's result is the workflow's business, and
# the monitor's), 1 otherwise.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONF="${TRANSIT_DISPATCH_CONF:-$HOME/.config/openwebmap/transit-dispatch.env}"
[[ -f $CONF ]] || { echo "missing $CONF (TRANSIT_DISPATCH_TOKEN=…)" >&2; exit 1; }
# shellcheck disable=SC1090
source "$CONF"
token="${TRANSIT_DISPATCH_TOKEN:-}"
[[ -n $token ]] || { echo "TRANSIT_DISPATCH_TOKEN not set in $CONF" >&2; exit 1; }
repo="${TRANSIT_DISPATCH_REPO:-}"
if [[ -z $repo ]]; then
  # https://github.com/owner/repo(.git) or git@github.com:owner/repo(.git)
  origin="$(git -C "$ROOT" remote get-url origin 2>/dev/null || true)"
  repo="$(sed -nE 's#^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)([^/]+/[^/]+)$#\2#p' <<<"$origin")"
  repo="${repo%.git}"
fi
[[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "no repository (TRANSIT_DISPATCH_REPO=owner/repo in $CONF)" >&2; exit 1; }
ref="${TRANSIT_DISPATCH_REF:-main}"
[[ $ref =~ ^[A-Za-z0-9_./-]+$ ]] || { echo "unsupported ref: $ref" >&2; exit 1; }

body="$(mktemp)"
trap 'rm -f "$body"' EXIT
# (the token as a header file, not an argument: arguments are visible in ps. Retried: network
# errors, 408, 429 and 5xx; not a refusal)
code="$(curl -sS --max-time 30 --retry 5 --retry-delay 20 --retry-all-errors -o "$body" -w '%{http_code}' \
  -X POST \
  -H @<(printf 'Authorization: Bearer %s\n' "$token") \
  -H 'Accept: application/vnd.github+json' \
  -H 'X-GitHub-Api-Version: 2022-11-28' \
  -d "{\"ref\":\"$ref\",\"inputs\":{\"if_due\":\"true\"}}" \
  "https://api.github.com/repos/$repo/actions/workflows/transit-import.yml/dispatches")" || {
  echo "dispatch failed (no answer from GitHub)" >&2
  exit 1
}
if [[ $code == 2?? ]]; then
  echo "started transit-import.yml on $repo@$ref"
else
  # 401: the token expired or was revoked; 403/404: it may not write this repository's Actions
  echo "dispatch refused (HTTP $code): $(head -c 500 "$body")" >&2
  exit 1
fi
