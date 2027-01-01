# shellcheck shell=bash
# Sourced by scripts/dev/update-stack.sh and stack-version.sh: which commit of main the shared
# Docker stack runs, and how far that is behind origin/main (docs/development.md#the-docker-stack).
#
# The version is the commit an image was built from: the label
# org.opencontainers.image.revision that scripts/ci/build-images.sh writes into every image
# (CI's on ghcr.io, and update-stack.sh's own build when CI hasn't pushed a commit yet). A
# container shows its image's labels. Images that `docker compose build` made (pnpm infra:up,
# the data scripts) have none: "unknown version".

STACK_PROJECT="${OWM_COMPOSE_PROJECT:-openwebmap}"
# the services CI builds an image of, per commit (MOTIS and Photon are upstream images)
STACK_SERVICES=(geocoder traffic places transit archive valhalla gateway)
# what those images are built from: a commit here changes what the stack does
STACK_PATHS=(apps/archive apps/geocoder apps/places apps/traffic apps/transit engine/crates/owm-search infra packages)
STACK_LABEL=org.opencontainers.image.revision

# stack_main_checkout <dir>: the main checkout of the repository <dir> is in (the first worktree).
# Not `awk … exit`: with pipefail, git dies of SIGPIPE once the list is long.
stack_main_checkout() {
  git -C "$1" worktree list --porcelain | sed -n '1s/^worktree //p'
}

# stack_running: one line per running (or restarting) container of the stack's own services:
# <service> <tab> <revision, empty if unknown>
stack_running() {
  local svc rev
  timeout 20 docker ps --filter "label=com.docker.compose.project=$STACK_PROJECT" \
    --format "{{.Label \"com.docker.compose.service\"}}	{{.Label \"$STACK_LABEL\"}}" 2>/dev/null |
    while IFS=$'\t' read -r svc rev; do
      [[ " ${STACK_SERVICES[*]} " == *" $svc "* ]] || continue
      [[ $rev =~ ^[0-9a-f]{40}$ ]] || rev=""
      printf '%s\t%s\n' "$svc" "$rev"
    done
}

# stack_state <git dir>: sets
#   STACK_UP       the services that run (space-separated), empty: no stack
#   STACK_UNKNOWN  those of them without a known version
#   STACK_VERSION  the oldest commit among the others (empty if none), the one to compare
#   STACK_MIXED    1 when the services run different commits
stack_state() {
  local git_dir=$1 svc rev oldest="" oldest_time="" t first=""
  STACK_UP="" STACK_UNKNOWN="" STACK_VERSION="" STACK_MIXED=0
  while IFS=$'\t' read -r svc rev; do
    [[ -n $svc ]] || continue
    STACK_UP+="${STACK_UP:+ }$svc"
    # a commit this repository doesn't have (another fork's image) is no version to compare
    if [[ -z $rev ]] || ! t=$(git -C "$git_dir" log -1 --format=%ct "$rev" -- 2>/dev/null) || [[ -z $t ]]; then
      STACK_UNKNOWN+="${STACK_UNKNOWN:+ }$svc"
      continue
    fi
    [[ -z $first || $first == "$rev" ]] || STACK_MIXED=1
    first=$rev
    if [[ -z $oldest_time ]] || ((t < oldest_time)); then oldest=$rev oldest_time=$t; fi
  done < <(stack_running | sort)
  STACK_VERSION=$oldest
}

# stack_behind <git dir> <commit> <target>: how many commits after <commit> up to <target>
# change STACK_PATHS
stack_behind() {
  # (:/ from the top of the repository: <git dir> is scripts/dev for stack-version.sh)
  git -C "$1" rev-list --count "$2..$3" -- "${STACK_PATHS[@]/#/:/}"
}

# age <unix time>: "3 days", "5 hours", "12 minutes"
stack_age() {
  local s=$(($(date +%s) - $1))
  if ((s >= 2 * 86400)); then
    echo "$((s / 86400)) days"
  elif ((s >= 2 * 3600)); then
    echo "$((s / 3600)) hours"
  else
    echo "$((s / 60)) minutes"
  fi
}

# stack_notice <git dir>: a notice on stderr when the running stack is behind origin/main (as
# of the last fetch, in any checkout) in STACK_PATHS, or runs images of unknown version.
# Silent without docker, without a stack, when it is current, or with OWM_STACK_NOTICE=0
# (update-stack.sh, which is about to change it). Never fails.
stack_notice() {
  local git_dir=$1 target n first when fix
  [[ ${OWM_STACK_NOTICE:-1} != 0 ]] || return 0
  command -v docker >/dev/null || return 0
  target=$(git -C "$git_dir" rev-parse -q --verify origin/main 2>/dev/null) || return 0
  stack_state "$git_dir"
  [[ -n $STACK_UP ]] || return 0
  fix="  update it: scripts/dev/update-stack.sh (from any checkout; it waits for running heavy jobs)"
  if [[ -n $STACK_UNKNOWN ]]; then
    {
      echo "notice: the Docker stack runs images of unknown version (${STACK_UNKNOWN// /, }: not started"
      echo "  by scripts/dev/update-stack.sh). They may run code days or weeks older than origin/main."
      echo "$fix"
    } >&2
    return 0
  fi
  n=$(stack_behind "$git_dir" "$STACK_VERSION" "$target" 2>/dev/null) || return 0
  ((n > 0)) || return 0
  # the oldest change the stack lacks: how long it has been behind
  first=$(git -C "$git_dir" rev-list "$STACK_VERSION..$target" -- "${STACK_PATHS[@]/#/:/}" | tail -n 1)
  when=$(git -C "$git_dir" log -1 --format=%ct "$first")
  {
    echo "notice: the Docker stack is behind origin/main: it runs $(git -C "$git_dir" log -1 \
      --format='%h from %cd' --date=format:'%Y-%m-%d %H:%M' "$STACK_VERSION")$( ((STACK_MIXED)) && echo " (its oldest service)"),"
    local paths="${STACK_PATHS[*]}"
    echo "  and $n newer commits change ${paths// /, } (the first $(stack_age "$when") ago)."
    echo "$fix"
  } >&2
}

# stack_motis_notice <git dir>: a notice on stderr when the running MOTIS is our own build
# (localhost/…, scripts/data/build-transit-motis.sh) and older than the newest of its patches on
# origin/main. update-stack.sh doesn't change that image: no CI job publishes it. By the time it
# was built, so one built later from an old checkout isn't noticed, and one built
# just before its patches were committed is. (nigiri-compact is off by default.) Never fails.
stack_motis_notice() {
  local git_dir=$1 id name image built patched
  command -v docker >/dev/null || return 0
  id=$(timeout 20 docker ps -q --filter "label=com.docker.compose.project=$STACK_PROJECT" \
    --filter "label=com.docker.compose.service=motis" 2>/dev/null | head -n 1)
  [[ -n $id ]] || return 0
  read -r name image < <(docker inspect --format '{{.Config.Image}} {{.Image}}' "$id" 2>/dev/null)
  [[ $name == localhost/* ]] || return 0
  built=$(docker image inspect --format '{{.Created}}' "$image" 2>/dev/null) || return 0
  built=$(date -d "$built" +%s 2>/dev/null) || return 0
  patched=$(git -C "$git_dir" log -1 --format=%ct origin/main -- \
    ':/scripts/data/transit-motis/*.patch' ':(top,exclude)scripts/data/transit-motis/nigiri-compact.patch' 2>/dev/null)
  [[ -n $patched ]] && ((built < patched)) || return 0
  {
    echo "notice: the MOTIS image is $(stack_age "$built") old, its patches on origin/main changed $(stack_age "$patched") ago:"
    echo "  its speed and memory aren't those of main. update-stack.sh doesn't change it."
    echo "  Build it with scripts/data/build-transit-motis.sh (docs/development.md#the-docker-stack)."
  } >&2
}
