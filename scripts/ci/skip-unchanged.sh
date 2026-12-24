#!/usr/bin/env bash
# For a required job of ci.yml: writes skip=true to the step's output when a pull request into
# main changes none of the paths the job depends on. The job's other steps have
# `if: steps.changed.outputs.skip != 'true'`, so it passes within seconds.
#
#   scripts/ci/skip-unchanged.sh <git pathspec> …
#
# A step inside the job, not a job of its own that the others `need`: those would queue a
# second time (docs/development.md#ci-runners). Needs a checkout with fetch-depth 2: a pull
# request's commit is its merge with main, and the first parent is main.
#
# On a merge train (scripts/ci/merge-train.ts) it compares with $TRAIN_BASE, the commit of main
# the train is built on.
#
# Never skips on main, which checks everything, nor on a pull request into another branch: when
# it is pointed at main later, its checks count without a new run, but its changes are more.
set -euo pipefail
if [[ ${GITHUB_REF:-} == refs/heads/train/* && -n ${TRAIN_BASE:-} ]]; then
  base="$TRAIN_BASE"
  git cat-file -e "$base^{commit}" 2>/dev/null || git fetch --quiet --depth 1 origin "$base"
elif [[ ${GITHUB_EVENT_NAME:-} == pull_request && ${GITHUB_BASE_REF:-} == main ]]; then
  base=HEAD^1
else
  exit 0
fi
for path in "$@"; do
  # a path that moved would otherwise never count as changed again
  [[ $path == :* || -e $path ]] || { echo "::error::$path is gone: correct the job's list in ci.yml, or the Dockerfile's COPY line"; exit 1; }
done
changed="$(git diff --name-only --no-renames "$base" HEAD -- "$@" .github/workflows/ci.yml scripts/ci/skip-unchanged.sh)"
if [[ -n $changed ]]; then
  printf 'This job checks:\n%s\n' "$changed"
else
  echo "::notice::Nothing this job checks has changed: skipped"
  echo "skip=true" >>"$GITHUB_OUTPUT"
fi
