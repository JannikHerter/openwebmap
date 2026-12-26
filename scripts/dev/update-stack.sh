#!/usr/bin/env bash
# Brings the shared Docker stack of this machine up to date with origin/main
# (docs/development.md#the-docker-stack): fast-forwards the main checkout, runs the images
# CI built and tested for its commit (infra/compose.images.yml, OWM_VERSION in infra/.env)
# and waits until the stack answers (wait-stack.sh). Run it from any checkout, after a merge
# that changes a service, and once a day (a T3 scheduled task does on the desktop).
#
#   scripts/dev/update-stack.sh
#
# - A no-op when the stack already runs origin/main.
# - Refuses (exit 2) when the main checkout isn't a clean `main` that can be fast-forwarded,
#   or while one of its data scripts runs (they read the checkout's files as they go).
# - Images: pulled from ghcr.io (OWM_IMAGES, default from the origin remote). If CI hasn't
#   pushed the commit yet (its run takes ~10 min after a merge), they are built here with
#   scripts/ci/build-images.sh, through heavy-lock.sh, and it says so.
# - Data: when the new version needs data this machine doesn't have (a search index it can't
#   read, a missing routing graph …), the stack keeps running the old version and the data
#   script to run in the main checkout is printed (exit 3). Data that only a feature needs
#   (road shields, Overture places, a basemap that covers the whole region) is printed as
#   "data:" lines after the update.
# - The switch holds every slot of heavy-lock.sh's queue: running heavy jobs (e2e tests,
#   builds) finish first, none starts while services restart. Only the services that run
#   are recreated: one stopped for a dev process (pnpm dev:traffic) stays stopped.
# - Memory limits: infra/compose.<size>.yml, the one the stack runs with, else by this
#   host's RAM (≥ 24 GiB: 16gb, ≥ 14 GiB: 12gb, else 8gb), OWM_STACK_SIZE overrides
#   (8gb, 12gb, 16gb).
# - When the new version doesn't come up (wait-stack.sh fails), the services go back to the
#   images and settings they ran before (exit 2).
# - Images of older versions than the one before are removed, so they don't pile up.
#
# The version a stack runs: scripts/dev/stack-version.sh. A log of each run goes to
# <main checkout>/data/logs/update-stack.log.
# Exit status: 0 current or updated · 2 refused or failed (the old version runs) · 3 the new
# version needs data first (the old version runs) · 75 heavy-lock's queue stayed busy · 64 usage
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source-path=SCRIPTDIR source=lib/stack.sh
source "$here/lib/stack.sh"
# shellcheck source-path=SCRIPTDIR source=lib/switch.sh
source "$here/lib/switch.sh"

say() { echo "update-stack: $*"; }
fail() {
  echo "update-stack: $*" >&2
  exit "${2:-2}"
}

switch=0
case ${1:-} in
  "") ;;
  --switch) switch=1 ;; # internal: the part that runs in heavy-lock's slots
  *)
    echo "usage: update-stack.sh" >&2
    exit 64
    ;;
esac

# OWM_STACK_MAIN: another checkout to run the stack from (the tests' stand-in)
main=${OWM_STACK_MAIN:-$(stack_main_checkout "$here")}
[[ -n $main && -f $main/infra/docker-compose.yml ]] || fail "no main checkout found (git worktree list)"
DATA="$main/data"
ENV_FILE="$main/infra/.env"
state="$DATA/.update-stack"
mkdir -p "$state" "$DATA/logs"
command -v docker >/dev/null || fail "docker isn't on PATH"
# wait-stack.sh's notice that the stack is behind: this script is what changes that
export OWM_STACK_NOTICE=0

if ((switch)); then
  : # the state comes from the environment (below)
else
  # a log of every run, for the scheduled run's report (once: the re-exec below inherits it)
  # (OWM_UPDATE_STACK_AGAIN: started over for a newer main, see "images", with log and lock)
  if [[ -z ${OWM_UPDATE_STACK_NEW:-}${OWM_UPDATE_STACK_AGAIN:-} ]]; then
    exec > >(tee -a "$DATA/logs/update-stack.log") 2>&1
    echo "=== $(date '+%F %T') update-stack.sh from ${PWD/#"$HOME"/\~}"
  fi
  # One update at a time: a second one waits, then finds the stack current. Kept across the
  # re-exec below (the same open file).
  if [[ -z ${OWM_UPDATE_STACK_NEW:-}${OWM_UPDATE_STACK_AGAIN:-} ]]; then
    exec 9>>"$state/lock"
    flock -n 9 || {
      say "another update runs; waiting for it"
      flock -w 7200 9 || fail "the other update didn't end within 2 h"
    }
  fi

  # --- the main checkout: a clean main, fast-forwarded --------------------------------------
  if [[ -z ${OWM_UPDATE_STACK_NEW:-} ]]; then
    [[ $(git -C "$main" branch --show-current) == main ]] ||
      fail "$main isn't on main ($(git -C "$main" branch --show-current)): the stack's compose files and data scripts come from it"
    [[ -z $(git -C "$main" status --porcelain --untracked-files=no) ]] ||
      fail "$main has uncommitted changes: commit or drop them first"
    # (the data scripts read the checkout's files as they run)
    running=$(data_script "$main")
    [[ -z $running ]] || fail "a data script of the main checkout runs ($running); try again when it's done"
    timeout 120 git -C "$main" fetch -q origin main || fail "git fetch in $main failed"
    head=$(git -C "$main" rev-parse HEAD)
    target=$(git -C "$main" rev-parse origin/main)
    if [[ $head != "$target" ]]; then
      git -C "$main" merge-base --is-ancestor "$head" "$target" ||
        fail "$main has commits that origin/main doesn't have"
      git -C "$main" merge -q --ff-only "$target"
      say "main checkout: $(git -C "$main" rev-parse --short "$head") → $(git -C "$main" rev-parse --short "$target")"
      # the data scripts run node there
      if ! git -C "$main" diff --quiet "$head" "$target" -- pnpm-lock.yaml; then
        (cd "$main" && pnpm install --frozen-lockfile --prefer-offline >"$DATA/logs/update-stack-pnpm.log" 2>&1) ||
          say "warning: pnpm install in $main failed ($DATA/logs/update-stack-pnpm.log): run it there before a data script"
      fi
    fi
    # Go on with the new version of this script: it knows what its services need (this one
    # where main has none yet).
    export OWM_UPDATE_STACK_NEW=$target
    new="$main/scripts/dev/update-stack.sh"
    [[ -x $new ]] || new="$here/update-stack.sh"
    exec "$new" "$@"
  fi
fi
target=${OWM_UPDATE_STACK_NEW:?}
short=${target:0:12}

# ===== the switch, in heavy-lock's slots: all of them, then recreate, wait, roll back =========
if ((switch)); then
  # Holds every slot of the queue (heavy-lock.sh gave us one): running jobs finish first,
  # waiting ones start after the switch. Ours are held by an ancestor, heavy-lock.sh.
  heavy="${OWM_HEAVY_DIR:-${XDG_RUNTIME_DIR:-/tmp/owm-$UID}/openwebmap-heavy}"
  mine=$(ancestors)
  mkdir -p "$heavy" && : >>"$heavy/slot-1.lock" && : >>"$heavy/slot-2.lock"
  deadline=$((SECONDS + ${OWM_UPDATE_STACK_SLOT_WAIT:-2700}))
  for f in "$heavy"/slot-*.lock; do
    exec {fd}>>"$f"
    flock -n "$fd" && continue
    holder=$(sed -n 's/^pid \([0-9]*\).*/\1/p' "${f%.lock}.info" 2>/dev/null || true)
    [[ -n $holder && $mine == *" $holder "* ]] && continue
    say "waiting for the heavy job in ${f##*/} to end: $(cat "${f%.lock}.info" 2>/dev/null || echo "?")"
    flock -w $((deadline > SECONDS ? deadline - SECONDS : 1)) "$fd" ||
      fail "heavy jobs held the queue for $((${OWM_UPDATE_STACK_SLOT_WAIT:-2700} / 60)) min: nothing changed, try again later" 75
  done
  say "holding the heavy-lock queue; switching ${UP_SERVICES} to $short"

  read -r -a files <<<"$NEW_FILES"
  read -r -a up <<<"$UP_SERVICES"
  compose() { docker compose -p "$STACK_PROJECT" "$@"; }
  rollback() {
    say "the new version didn't come up: $1; going back to what ran before"
    if [[ -f $state/env.before ]]; then cp "$state/env.before" "$ENV_FILE"; else rm -f "$ENV_FILE"; fi
    local svc ok=1
    for svc in "${up[@]}"; do
      local old
      read -r -a old <<<"$(sed -n "s/^$svc\t//p" "$state/files.before")"
      compose "${old[@]}" -f "$state/rollback.yml" --profile traffic --profile apps \
        up -d --no-build --no-deps "$svc" || ok=0
    done
    if ((ok)) && "$here/wait-stack.sh" "${up[@]}" --timeout 600; then
      fail "rolled back: the stack runs what it ran before. The new version's failure: $1"
    fi
    fail "the new version failed ($1), and so did the rollback: look at docker ps, then wait-stack.sh"
  }

  cp "$ENV_FILE" "$state/env.before" 2>/dev/null || rm -f "$state/env.before"
  env_set OWM_IMAGES "$OWM_IMAGES" "the images scripts/dev/update-stack.sh runs (infra/compose.images.yml)"
  env_set OWM_VERSION "$target"
  # compose.images.yml sends "Report a problem" notes to the live OSM API (a deployment's
  # default); a development machine keeps docker-compose.yml's dev API (ADR 0006)
  [[ -n $(env_get PLACES_OSM_API) ]] ||
    env_set PLACES_OSM_API https://master.apis.dev.openstreetmap.org \
      "OSM's dev API for notes from this machine's tests (compose.images.yml would use the live one)"
  started=$SECONDS
  if ! compose "${files[@]}" --profile traffic --profile apps up -d --no-build --no-deps "${up[@]}"; then
    rollback "docker compose up failed"
  fi
  if ! "$here/wait-stack.sh" "${up[@]}" --timeout "${OWM_UPDATE_STACK_WAIT:-600}"; then
    rollback "wait-stack.sh failed"
  fi
  say "the stack answers again after $((SECONDS - started)) s"
  exit 0
fi

# ===== preparation: what runs, which images, which data, without touching the stack ==========
stack_state "$main"
if [[ -z $STACK_UP ]]; then
  say "no stack runs (compose project $STACK_PROJECT): nothing to update. Start it in $main with"
  say "  docker compose -f infra/docker-compose.yml -f infra/compose.<size>.yml -f infra/compose.images.yml --profile traffic --profile apps up -d"
  exit 0
fi
if [[ -z $STACK_UNKNOWN && $STACK_MIXED == 0 && $STACK_VERSION == "$target" ]]; then
  say "the stack already runs origin/main ($short): nothing to do"
  exit 0
fi
before=${STACK_VERSION:0:12}
[[ -n $STACK_UNKNOWN ]] && before="images of unknown version ($STACK_UNKNOWN)${before:+ and $before}"
say "the stack runs ${before:-?}; updating to origin/main $short (committed $(git -C "$main" log -1 --format=%cr "$target"))"

# every service that runs (MOTIS, Photon too: their settings may change with the compose files)
mapfile -t up < <(docker ps --filter "label=com.docker.compose.project=$STACK_PROJECT" \
  --format '{{.Label "com.docker.compose.service"}}' | sort -u)

# the files each service runs with now, for a rollback
files_of() {
  local label f
  label=$(docker ps -a --filter "label=com.docker.compose.project=$STACK_PROJECT" \
    --filter "label=com.docker.compose.service=$1" \
    --format '{{.Label "com.docker.compose.project.config_files"}}' | head -n 1)
  IFS=, read -ra paths <<<"${label:-$main/infra/docker-compose.yml}"
  # (not an earlier rollback's data/.update-stack/rollback.yml: the new one replaces it)
  for f in "${paths[@]}"; do
    [[ -f $main/infra/${f##*/} ]] && printf -- '-f %s ' "$main/infra/${f##*/}"
  done
  return 0
}
: >"$state/files.before"
for svc in "${up[@]}"; do printf '%s\t%s\n' "$svc" "$(files_of "$svc")" >>"$state/files.before"; done

# memory limits: the size file the stack runs with, else by RAM
size=${OWM_STACK_SIZE:-}
if [[ -z $size ]]; then
  size=$({ grep -o 'compose\.[0-9]*gb\.yml' "$state/files.before" || true; } | sort | uniq -c | sort -rn | awk 'NR == 1 { print $2 }')
  size=${size#compose.} size=${size%.yml}
fi
if [[ -z $size ]]; then
  ram_kib=$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo)
  if ((ram_kib >= 24 * 1024 * 1024)); then size=16gb; elif ((ram_kib >= 14 * 1024 * 1024)); then size=12gb; else size=8gb; fi
fi
[[ -f $main/infra/compose.$size.yml ]] || fail "no infra/compose.$size.yml (OWM_STACK_SIZE: 8gb, 12gb or 16gb)"
files=(-f "$main/infra/docker-compose.yml" -f "$main/infra/compose.$size.yml" -f "$main/infra/compose.images.yml")

# The new version's services: one that runs but is gone from the compose files stays as it
# is, one that is new is named (not started: a stack without traffic/places is deliberate).
out=$(OWM_IMAGES=${OWM_IMAGES:-x} OWM_VERSION=$target docker compose -p "$STACK_PROJECT" \
  "${files[@]}" --profile '*' config --services 2>&1) ||
  fail "docker compose config fails with the new compose files: ${out##*$'\n'} (the stack runs what it ran)"
mapfile -t known <<<"$out"
kept=()
for svc in "${up[@]}"; do
  if [[ " ${known[*]} " == *" $svc "* ]]; then kept+=("$svc"); else say "$svc runs but the new version has no such service: left as it is"; fi
done
up=("${kept[@]}")
# (no names would start every service of the profiles)
((${#up[@]})) || fail "none of the services that run is in the new compose files (the stack runs what it ran)"
existing=$(docker ps -a --filter "label=com.docker.compose.project=$STACK_PROJECT" --format '{{.Label "com.docker.compose.service"}}')
new_services=()
for svc in "${known[@]}"; do
  [[ " ${up[*]} " == *" $svc "* || $svc == photon ]] && continue
  if [[ $'\n'$existing$'\n' == *$'\n'$svc$'\n'* ]]; then
    say "$svc is stopped (for a dev process?): left as it is"
  else
    new_services+=("$svc")
  fi
done

# --- images: CI's, else built here ---------------------------------------------------------
OWM_IMAGES=${OWM_IMAGES:-$(env_get OWM_IMAGES)}
if [[ -z $OWM_IMAGES ]]; then
  # git@github.com:Owner/repo.git or https://github.com/Owner/repo(.git): ghcr.io wants lower case
  repo=$(git -C "$main" remote get-url origin | sed -E 's#^(git@|https://)github\.com[:/]##; s#\.git$##')
  OWM_IMAGES="ghcr.io/${repo,,}"
fi
# find_images: pull = the images to pull, missing = the services CI hasn't pushed an image of
find_images() {
  local svc img there
  missing=() pull=()
  for svc in "${STACK_SERVICES[@]}"; do
    img="$OWM_IMAGES/$svc:$target" there=0
    image_there "$img" || there=$?
    case $there in 1) pull+=("$img") ;; 2) missing+=("$svc") ;; esac
  done
}
# ci_running: CI's run for the commit hasn't finished (it pushes the images at its end)
ci_running() {
  local n
  command -v gh >/dev/null || return 1
  n=$(cd "$main" && timeout 30 gh run list --commit "$target" --workflow ci.yml \
    --json status --jq '[.[] | select(.status != "completed")] | length' 2>/dev/null) || return 1
  [[ $n =~ ^[1-9] ]]
}
find_images
# Right after a merge: wait for CI's images (~10 min) rather than build them all here.
ci_wait=${OWM_UPDATE_STACK_CI_WAIT:-1800}
if ((${#missing[@]})) && ((ci_wait > 0)) && ci_running; then
  say "CI's run for $short hasn't pushed its images yet: waiting for it (at most $((ci_wait / 60)) min)"
  started=$SECONDS
  while ((${#missing[@]})) && ((SECONDS - started < ci_wait)) && ci_running; do
    sleep 30
    find_images
  done
  sleep 5 # the last image may still be on its way when the run reports done
  find_images
fi
# A newer merge takes the place of a run that still waits (ci.yml): this commit then never gets
# images. Start over with the newer main and wait for its run, rather than build them here.
if ((${#missing[@]})) && ! ci_running && timeout 120 git -C "$main" fetch -q origin main &&
  [[ $(git -C "$main" rev-parse origin/main) != "$target" ]]; then
  say "CI has no images for $short, and main has moved on: starting over with the newer main"
  unset OWM_UPDATE_STACK_NEW
  export OWM_UPDATE_STACK_AGAIN=1
  exec "$here/update-stack.sh" "$@"
fi
if ((${#missing[@]} == 0 && ${#pull[@]})); then pull_images "${pull[@]}"; fi
if ((${#missing[@]})); then
  say "CI hasn't pushed images for $short yet (${missing[*]}; its publish-images job runs ~10 min after a merge, or ghcr.io denied access: docker login?): building them here"
  started=$SECONDS
  (cd "$main" && "$here/heavy-lock.sh" -- scripts/ci/build-images.sh "$OWM_IMAGES" "$target") >"$DATA/logs/update-stack-build.log" 2>&1 ||
    fail "building the images failed ($DATA/logs/update-stack-build.log); the old version runs"
  say "built in $((SECONDS - started)) s"
fi

# --- data the new version needs --------------------------------------------------------------
# (what is checked: data_needs in lib/switch.sh)
mapfile -t images < <(OWM_IMAGES=$OWM_IMAGES OWM_VERSION=$target docker compose -p "$STACK_PROJECT" "${files[@]}" \
  --profile traffic --profile apps config --images 2>/dev/null)
data_needs "$DATA" "$main/scripts/data" "$OWM_IMAGES/geocoder:$target" "${images[@]}"
if ((${#required[@]})); then
  say "the new version needs data this machine doesn't have; the stack keeps running what it ran."
  say "Run in $main (data scripts only there, AGENTS.md), then this script again:"
  for r in "${required[@]}"; do echo "data (required): $r"; done
  for r in "${recommended[@]}"; do echo "data: $r"; done
  exit 3
fi

# --- rollback: each service's image as it runs now, under a name of its own ------------------
{
  echo "# written by scripts/dev/update-stack.sh: the images that ran before its last switch"
  echo "services:"
  for svc in "${up[@]}"; do
    id=$(docker ps --filter "label=com.docker.compose.project=$STACK_PROJECT" \
      --filter "label=com.docker.compose.service=$svc" --format '{{.ID}}' | head -n 1)
    docker tag "$(docker inspect -f '{{.Image}}' "$id")" "openwebmap/$svc:before-update"
    echo "  $svc:"
    echo "    image: openwebmap/$svc:before-update"
  done
} >"$state/rollback.yml"

# --- the switch -------------------------------------------------------------------------------
export OWM_IMAGES NEW_FILES="${files[*]}" UP_SERVICES="${up[*]}"
started=$SECONDS
set +e
"$here/heavy-lock.sh" --profile batch -- "$here/update-stack.sh" --switch
code=$?
set -e
((code == 0)) || exit "$code"

# --- old images: the version before stays for going back by hand, older ones go -------------
drop_images "$OWM_IMAGES" "$target" ${STACK_VERSION:+"$STACK_VERSION"}

say "done in $((SECONDS - started)) s: the stack runs origin/main $short ($(git -C "$main" log -1 --format='%cd' --date=format:'%Y-%m-%d %H:%M' "$target")), memory limits compose.$size.yml"
for svc in "${new_services[@]}"; do
  say "$svc is new or was never started here: start it in $main/infra with"
  say "  docker compose -p $STACK_PROJECT -f docker-compose.yml -f compose.$size.yml -f compose.images.yml up -d --no-build $svc"
done
for r in "${recommended[@]}"; do echo "data: $r"; done
exit 0
