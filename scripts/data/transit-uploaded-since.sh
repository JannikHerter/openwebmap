#!/usr/bin/env bash
# Whether a run of the transit import workflow (.github/workflows/transit-import.yml) on main
# uploaded to the box since a time: its step "Upload to the box" succeeded at or after it. The
# workflow's backup schedules ask this, so that only the first of the day's runs that gets
# through uploads (each upload makes the box restart MOTIS).
#
#   scripts/data/transit-uploaded-since.sh <time>     e.g. 2026-12-11T05:00:00Z
#
# Exit 0 (and names the run) if one did, 1 if none did, 2 if GitHub couldn't be asked.
# Needs gh with a token that may read the repository's Actions (GH_TOKEN), and
# GITHUB_REPOSITORY (owner/repo); the run GITHUB_RUN_ID (the one asking) doesn't count.
set -euo pipefail

[[ $# == 1 ]] || { echo "usage: $0 <time>" >&2; exit 2; }
repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY (owner/repo) not set}"
# (the API's times are like 2026-12-11T05:03:12Z: compared as strings in this form)
since="$(date -u -d "$1" +%Y-%m-%dT%H:%M:%SZ)" || exit 2
# a run started the day before can upload today (a re-run keeps its creation time)
created="$(date -u -d "$1 - 1 day" +%Y-%m-%d)"

runs="$(gh api --paginate "repos/$repo/actions/workflows/transit-import.yml/runs?branch=main&created=%3E%3D$created&per_page=100" \
  --jq '.workflow_runs[] | select(.event != "pull_request") | .id')" || exit 2
for id in $runs; do
  [[ $id != "${GITHUB_RUN_ID:-}" ]] || continue
  # (every attempt's jobs: a re-run's upload counts, and so does an earlier attempt's)
  at="$(gh api --paginate "repos/$repo/actions/runs/$id/jobs?filter=all&per_page=100" \
    --jq ".jobs[].steps[] | select(.name == \"Upload to the box\" and .conclusion == \"success\" and .completed_at >= \"$since\") | .completed_at")" || exit 2
  if [[ -n $at ]]; then
    echo "run $id uploaded at ${at%%$'\n'*}"
    exit 0
  fi
done
echo "no upload since $since"
exit 1
