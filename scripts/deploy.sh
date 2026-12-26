#!/usr/bin/env bash
# Deploys a version of main on the server it runs on (docs/hosting.md#deploying): checks first, then
# switches, waits until every service answers, and goes back by itself when one doesn't.
#
#   scripts/deploy.sh                    the newest commit of main that CI has pushed images of
#   scripts/deploy.sh <version>          that one: a commit of main, a server release
#                                        (server-2026-12-25), or `release` for the newest of those
#   scripts/deploy.sh back               the version that ran before the last deploy
#   scripts/deploy.sh check [<version>]  only the checks. Loads the images, changes nothing else
#
#   --steps-done   the steps that this version asks for (docs/server-updates.md) are done
#   --anyway       deploy although the running version isn't well, or can't be restored exactly.
#                  After a failed way back: stop trying it, so that the next deploy can repair
#
# - Nothing changes, neither services nor settings nor checkout, before all of this is true: the
#   checkout is a clean commit of main, no data script runs, the images are here, the data that the
#   new version needs is here (a search index it can read …), its settings are complete, the
#   running version is well, and it can be started again exactly as it runs now (Compose's
#   fingerprint of each container's settings, `config --hash`).
# - Only one deploy at a time; a second one stops at once. During the switch it holds the locks of
#   the data swaps: a swap waits, and the monitor restarts nothing.
# - The switch runs on its own: a lost ssh connection doesn't stop it. Ctrl+C takes it back. Cut by
#   a reboot or a kill, the next run of this script first goes back to what ran before.
# - Services that are stopped stay stopped. A new one is started, and removed again on the way back.
# - Going back restores images, infra/.env and the checkout. NEVER DATA: what was swapped in since,
#   and what the new version wrote itself, stays (docs/hosting.md#going-back).
# - Images of older versions than the one before are removed.
#
# State: data/.deploy (before: what `back` goes to), log: data/logs/deploy.log.
# Environment: OWM_DEPLOY_WAIT (600: seconds for the services to answer), OWM_DEPLOY_SOAK (60: then
# it looks once more), OWM_DEPLOY_LOCK_WAIT (900: for a data swap to end), and wait-stack.sh's
# HEALTH_QUERY, HEALTH_FROM and HEALTH_TO, for a map without Berlin.
# Exit status: 0 deployed, or nothing to do · 2 refused or failed: the version before runs · 3 it
# needs data or a step first: the version before runs · 4 FAILED, AND GOING BACK FAILED TOO ·
# 64 usage · 75 another deploy or data swap runs
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# (the script goes on from a copy, data/.deploy/run: the checkout changes under it)
ROOT=${OWM_DEPLOY_ROOT:-$(cd "$here/.." && pwd)}
# shellcheck source-path=SCRIPTDIR source=dev/lib/stack.sh
source "$here/dev/lib/stack.sh"
# shellcheck source-path=SCRIPTDIR source=dev/lib/switch.sh
source "$here/dev/lib/switch.sh"

DATA="$ROOT/data"
ENV_FILE="$ROOT/infra/.env"
STATE="$DATA/.deploy"
LOG="$DATA/logs/deploy.log"
SWITCHING="$STATE/switching" # what ran before; there while a switch is under way
GIVEN_UP="$STATE/given-up"   # the same, when --anyway gave up going back; there until a deploy works
# (compose would take these over infra/.env, and only this once)
unset OWM_VERSION OWM_IMAGES
export OWM_STACK_NOTICE=0 COMPOSE_IGNORE_ORPHANS=1

mode=deploy
say() {
  echo "deploy: $*"
  # (the switch writes into the log anyway)
  [[ $mode == --* ]] || echo "deploy: $*" >>"$LOG"
}
fail() {
  say "$1" >&2
  exit "${2:-2}"
}
usage() {
  sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2
  exit 64
}

version="" steps_done=0 anyway=0
for arg in "$@"; do
  case $arg in
    --switch | --undo) mode=$arg ;; # internal: the part that runs on its own
    --steps-done) steps_done=1 ;;
    --anyway) anyway=1 ;;
    check) mode=check ;;
    -*) usage ;;
    *)
      [[ -z $version ]] || usage
      version=$arg
      ;;
  esac
done

git_() { git -C "$ROOT" "$@"; }
named() { git_ log -1 --format='%h of %cd' --date=format:'%Y-%m-%d %H:%M' "$1"; }

# compose <folder with infra/> <settings> …: with the files the stack runs with ($FILES), as they
# are in that folder, and paths as from this checkout. One that isn't there is your own, unknown
# to git: the checkout's.
compose() {
  local dir=$1 env=$2 f files=()
  shift 2
  for f in "${FILES[@]}"; do
    if [[ $f == /* ]]; then
      files+=(-f "$f")
    elif [[ ! -f $dir/infra/$f && -z $(git_ ls-files "infra/$f") ]]; then
      files+=(-f "$ROOT/infra/$f")
    else
      files+=(-f "$dir/infra/$f")
    fi
  done
  docker compose --progress quiet -p "$STACK_PROJECT" --project-directory "$ROOT/infra" --env-file "$env" "${files[@]}" "$@"
}

# containers <format> [docker ps's options]: a line per container of the stack
SERVICE='{{.Label "com.docker.compose.service"}}'
containers() {
  docker ps "${@:2}" --filter "label=com.docker.compose.project=$STACK_PROJECT" \
    --filter label=com.docker.compose.oneoff=False --format "$1" | sort -u
}
ids_of() { containers '{{.ID}}' -a --filter "label=com.docker.compose.service=$1"; }
remove() { # <service …>: their containers, never their volumes
  local svc
  for svc in "$@"; do ids_of "$svc" | xargs -r docker rm -f >/dev/null || say "can't remove the container of $svc"; done
}

# keep_live <settings> <commit>: they are what runs. For a later deploy, after infra/.env was edited
keep_live() {
  mkdir -p "$STATE/live"
  cp -p "$1" "$STATE/live/env.new"
  mv -f "$STATE/live/env.new" "$STATE/live/env"
  echo "$2" >"$STATE/live/checkout"
}

# answers <seconds> <service …>: they answer real requests, and so does the public address. Returns
# 1 when they didn't in that time, 2 when one failed for sure
answers() {
  "$here/dev/wait-stack.sh" "${@:2}" --timeout "$1" || return
  local site
  site=$(env_get OWM_SITE)
  site=${site%%[ ,]*}
  [[ -z $site ]] || curl -fsS --retry 3 --retry-all-errors --max-time 20 -o /dev/null "https://$site/" 2>&1 || {
    echo "https://$site/ doesn't answer"
    return 1
  }
}

# ===== the switch and the way back, on their own (run_alone), from what $SWITCHING says ===========
restarts() { # <service …>: how often Docker started each container of them again
  local svc
  for svc in "$@"; do
    ids_of "$svc" | xargs -r docker inspect --format "$svc {{.Id}} {{.RestartCount}}"
  done
}

undo() { # <why>
  trap '' TERM INT # (nothing stops it from here on, a command that fails neither)
  trap - EXIT
  set +e
  local why=$1 id name from=$ROOT code=2 try old=() new=() wait=${OWM_DEPLOY_WAIT:-600}
  [[ -e $SWITCHING/failed ]] || anyway=0 # (nothing to give up on yet: it was only cut off)
  ((anyway == 0 || wait < 30)) || wait=30 # (it had its time)
  mapfile -t old <"$SWITCHING/services"
  mapfile -t new <"$SWITCHING/new-services"
  say "$why"
  say "GOING BACK to $(named "$(<"$SWITCHING/version")")"
  remove "${new[@]}"
  # (an image of the same name can be another one by now: MOTIS', built on this host)
  while read -r name id; do
    [[ $(docker image inspect --format '{{.Id}}' "$name" 2>/dev/null) == "$id" ]] || docker tag "$id" "$name" || true
  done <"$SWITCHING/images"
  # settings that weren't live before the deploy either would be gone with the file
  if ! cmp -s "$SWITCHING/env" "$SWITCHING/env.found"; then
    cp -p "$SWITCHING/env.found" "$STATE/env.failed"
    say "infra/.env had settings that weren't live before: it is now data/.deploy/env.failed"
  fi
  { cp -p "$SWITCHING/env" "$ENV_FILE.deploy" && mv -f "$ENV_FILE.deploy" "$ENV_FILE"; } ||
    say "infra/.env can't be written: the services start with data/.deploy/switching/env"
  if ! git_ reset -q --keep "$(<"$SWITCHING/checkout")"; then
    say "the checkout can't go back (above): the services start from the copy in data/.deploy/switching"
    from=$SWITCHING
  fi
  # More than once: when `compose up` was cut off, Docker still carries out the stops it had asked for,
  # and a container that this one finds running ends a moment later. (No use after a full wait.)
  for try in 1 2 3; do
    ((try == 1)) || say "going back, try $try of 3"
    compose "$from" "$SWITCHING/env" --profile '*' up -d --no-build --no-deps "${old[@]}" || continue
    code=0
    OWM_WAIT_EXITED_GRACE=5 answers "$wait" "${old[@]}" || code=$?
    ((code == 2)) || break
  done
  if ((code == 0)); then
    rm -rf "${STATE:?}/switching" "${STATE:?}/given-up"
    say "WENT BACK: what ran before runs again and answers. The deploy failed: $why"
    say "data/ was not touched: what the new version wrote there itself stays (docs/hosting.md#going-back)"
    [[ -x $ROOT/scripts/deploy.sh ]] || say "this version has no scripts/deploy.sh yet: git pull before the next deploy"
    exit 2
  fi
  if ((anyway)); then
    rm -rf "${STATE:?}/given-up"
    mv -T "$SWITCHING" "$GIVEN_UP"
    say "GAVE UP going back: what ran before is restored as far as possible (the rest: data/.deploy/given-up), but doesn't answer"
    say "now the deploy that repairs it: scripts/deploy.sh --anyway [<version>]"
    exit 2
  fi
  touch "$SWITCHING/failed"
  cat <<BOX
################################################################################
##  THE DEPLOY FAILED, AND SO DID GOING BACK. THE SITE MAY BE DOWN. LOOK NOW.
##
##  Why the deploy failed:   $why
##  Why going back failed:   the lines above this box (data/logs/deploy.log)
##
##  Look:        docker ps -a; docker logs --tail 50 $STACK_PROJECT-<service>-1
##  Try again:   scripts/deploy.sh      (goes back first, deploys nothing)
##  Or repair with another version, when the one before can't be saved:
##    scripts/deploy.sh --anyway              (stops trying to go back)
##    scripts/deploy.sh --anyway [<version>]  (deploys it)
##  By hand, in $ROOT:
##    git reset --keep $(<"$SWITCHING/checkout")
##    cp -p data/.deploy/switching/env infra/.env
##    cd infra && docker compose -p $STACK_PROJECT $(printf -- '-f %s ' "${FILES[@]}")--profile '*' \\
##      up -d --no-build ${old[*]}
################################################################################
BOX
  exit 4
}

if [[ $mode == --* ]]; then
  [[ -d $SWITCHING ]] || exit 64
  trap '' HUP
  mapfile -t FILES <"$SWITCHING/files"
  [[ $mode == --switch ]] || undo "the last deploy was cut off in the middle ($(<"$SWITCHING/at"))"
  trap 'undo "stopped by hand"' TERM INT
  trap 'undo "a command of the switch failed (above)"' EXIT
  target=$(<"$SWITCHING/target") before=$(<"$SWITCHING/version")
  mapfile -t up <"$SWITCHING/up"
  started=$SECONDS soak=${OWM_DEPLOY_SOAK:-60}
  say "switching to $(named "$target"): ${up[*]}"
  git_ reset -q --keep "$target" || undo "git can't move the checkout to the new version"
  env_set OWM_VERSION "$target"
  compose "$ROOT" "$ENV_FILE" --profile '*' up -d --no-build --no-deps "${up[@]}" || undo "docker compose up failed"
  answers "${OWM_DEPLOY_WAIT:-600}" "${up[@]}" || undo "the new version doesn't answer (details above)"
  say "everything answers after $((SECONDS - started)) s; looking once more in $soak s"
  first=$(restarts "${up[@]}")
  sleep "$soak"
  second=$(restarts "${up[@]}")
  [[ $first == "$second" ]] ||
    undo "the new version stops again and again: $(comm -13 <(sort <<<"$first") <(sort <<<"$second") | cut -d' ' -f1 | sort -u | paste -sd ' ')"
  answers 60 "${up[@]}" || undo "the new version answered at first, and then no more"

  trap '' TERM INT # (too late to take it back that way)
  trap - EXIT
  keep_live "$ENV_FILE" "$target"
  rm -rf "${STATE:?}/given-up"
  mapfile -t gone <"$SWITCHING/gone"
  mapfile -t notes <"$SWITCHING/notes"
  remove "${gone[@]}"
  if [[ $target != "$before" ]]; then
    rm -rf "${STATE:?}/before"
    mv -T "$SWITCHING" "$STATE/before"
  else # (only settings changed: `back` still goes to the version before this one)
    rm -rf "${STATE:?}/switching"
    before=$(cat "$STATE/before/version" 2>/dev/null) || before=$target
  fi
  drop_images "$(env_get OWM_IMAGES)" "$target" "$before"
  say "DEPLOYED: $(named "$target") runs. To go back: scripts/deploy.sh back"
  for line in "${notes[@]}"; do say "$line"; done
  [[ -x $ROOT/scripts/deploy.sh ]] || say "this version has no scripts/deploy.sh yet: git pull before the next deploy"
  exit 0
fi

# run_alone --switch | --undo [--anyway]: that part in a session of its own, which writes into the log, shown
# here. It inherits the locks (file descriptors 6 to 9), so they stay held when this script is gone.
run_alone() {
  local pid shown code size
  size=$(stat -c %s "$LOG")
  setsid tail -c "+$((size + 1))" --pid=$$ -f "$LOG" 2>/dev/null 6>&- 7>&- 8>&- 9>&- &
  shown=$!
  setsid "$here/deploy.sh" "$@" >>"$LOG" 2>&1 </dev/null &
  pid=$!
  trap 'exit 1' HUP
  trap 'echo "deploy: stopping. It goes back to what ran before: wait for that"; kill -TERM -- "-$pid" 2>/dev/null' INT TERM
  set +e
  while :; do
    wait "$pid"
    code=$?
    ((code > 128)) || break # (more: a signal ended the wait, not the switch)
    kill -0 "$pid" 2>/dev/null || { wait "$pid"; code=$?; break; }
  done
  sleep 1.5 # (tail looks once a second)
  kill "$shown" 2>/dev/null
  [[ $code =~ ^[024]$ ]] || say "the switch was cut off ($code): run scripts/deploy.sh again, it goes back to what ran before" >&2
  exit "$code"
}

# hold_data: no data swap from here to the end, and no restart by the monitor, which asks for the
# same locks. In the order in which swap-staged.sh takes them. The first one only shared: a
# download that is staged for a later swap doesn't matter.
hold_data() {
  local wait=${OWM_DEPLOY_LOCK_WAIT:-900}
  mkdir -p "$DATA/transit"
  exec 6>>"$DATA/.region-stage.lock" 7>>"$DATA/transit/.lock"
  if flock -n -s 6 && flock -n 7; then return 0; fi
  say "waiting for a data swap to end (at most $((wait / 60)) min)"
  { flock -w "$wait" -s 6 && flock -w "$wait" 7; } ||
    fail "a data swap or import still runs: nothing changed, try again later" 75
}

# what runs (stack_state); when nothing does after a failed way back, the version that should
runs() {
  stack_state "$ROOT"
  if [[ -z $STACK_UP && -d $GIVEN_UP ]]; then STACK_UP=$(paste -sd ' ' "$GIVEN_UP/services") STACK_VERSION=$(<"$GIVEN_UP/version"); fi
}

no_data_script() {
  local script
  script=$(data_script "$ROOT")
  [[ -z $script ]] || fail "a data script runs ($script). Wait for it. The monthly update can be stopped for a deploy (systemctl --user stop owm-region-update): started again, it goes on where it was"
}

[[ -f $ROOT/infra/docker-compose.yml ]] || fail "no checkout of OpenWebMap at $ROOT"
command -v docker >/dev/null || fail "docker isn't on PATH"

# ===== first part, the checkout's script: one at a time, and which version =======================
if [[ -z ${OWM_DEPLOY_TARGET:-} ]]; then
  mkdir -p "$STATE" "$DATA/logs" "$DATA/.update-stack"
  chmod 700 "$STATE" # (copies of infra/.env)
  echo "=== $(date '+%F %T') deploy.sh $*" >>"$LOG"
  exec 9>>"$STATE/lock" 8>>"$DATA/.update-stack/lock" # (the second one is update-stack.sh's)
  { flock -n 9 && flock -n 8; } || fail "another deploy is running here (data/logs/deploy.log): nothing done" 75

  if [[ -d $SWITCHING ]]; then
    [[ $mode != check ]] ||
      fail "a deploy was cut off in the middle ($(<"$SWITCHING/at")): scripts/deploy.sh goes back to what ran before"
    say "the last deploy was cut off in the middle: first back to what ran before. Then run this again"
    hold_data
    rm -rf "${STATE:?}/run"
    mkdir "$STATE/run"
    cp -a "$here" "$STATE/run/scripts"
    here=$STATE/run/scripts
    export OWM_DEPLOY_ROOT=$ROOT
    if ((anyway)); then run_alone --undo --anyway; else run_alone --undo; fi
  fi

  [[ -z $(git_ status --porcelain --untracked-files=no) ]] ||
    fail "the checkout has changes (git status): drop them, or bring them to main"
  no_data_script
  runs
  [[ -n $STACK_UP ]] || fail "no stack runs (compose project $STACK_PROJECT). The first start: docs/hosting.md#deploying"
  images=$(env_get OWM_IMAGES)
  [[ -n $images && -z $STACK_UNKNOWN ]] ||
    fail "this stack doesn't run CI's images (${STACK_UNKNOWN:-no OWM_IMAGES in infra/.env}): docs/hosting.md#deploying"
  ((STACK_MIXED == 0 || anyway)) ||
    fail "the services run different versions, and going back would give all the oldest, $(named "$STACK_VERSION"): bring them to one first, or --anyway"
  timeout 120 git -C "$ROOT" fetch -q origin main:refs/remotes/origin/main 'refs/tags/server-*:refs/tags/server-*' ||
    fail "git fetch failed"
  git_ merge-base --is-ancestor HEAD origin/main || fail "the checkout has commits that origin/main doesn't have"

  case $version in
    "")
      target=$(newest_images "$ROOT" "$images" "$STACK_VERSION" origin/main)
      newest=$(git_ rev-parse origin/main)
      if [[ ${target:=$STACK_VERSION} != "$newest" ]]; then
        say "main is $(git_ rev-list --count "$target..$newest") commits further ($(named "$newest")). CI has no images for that (yet: ~10 min after a merge)"
      fi
      ;;
    back)
      target=$(cat "$STATE/before/version" 2>/dev/null) || fail "no version before is known: name one (scripts/deploy.sh <commit>)"
      ;;
    release)
      version=$(git_ tag -l 'server-*' --sort=-version:refname | sed -n 1p)
      [[ -n $version ]] || fail "there is no server release yet"
      target=$(git_ rev-parse "$version^{commit}")
      ;;
    *) target=$(git_ rev-parse -q --verify "$version^{commit}") || fail "no such version: $version" ;;
  esac
  git_ merge-base --is-ancestor "$target" origin/main || fail "$version isn't on main: CI makes images only of main"

  # Go on from copies: next (the version's files) and run (these scripts, from the newer of the two
  # versions: it knows what its services need, and an older one may not have them).
  rm -rf "${STATE:?}/next" "${STATE:?}/run"
  mkdir "$STATE/next" "$STATE/run"
  git_ archive "$target" infra scripts | tar -x -C "$STATE/next"
  newer=HEAD
  if git_ merge-base --is-ancestor HEAD "$target" && [[ -x $STATE/next/scripts/deploy.sh ]]; then newer=$target; fi
  git_ archive "$newer" scripts | tar -x -C "$STATE/run"
  export OWM_DEPLOY_ROOT=$ROOT OWM_DEPLOY_TARGET=$target
  exec "$STATE/run/scripts/deploy.sh" "$@"
fi

# ===== second part, that version's script: every check ===========================================
target=$OWM_DEPLOY_TARGET next=$STATE/next
runs
now=$STACK_VERSION images=$(env_get OWM_IMAGES)

# the compose files the stack runs with: names in infra/, the whole path of one elsewhere
FILES=()
config_files=$(containers '{{.Label "com.docker.compose.project.config_files"}}' -a --filter label=com.docker.compose.service=gateway)
IFS=, read -r -a paths <<<"${config_files%%$'\n'*}"
for f in "${paths[@]}"; do
  if [[ $f -ef $ROOT/infra/${f##*/} || $f == "$STATE"/* ]]; then FILES+=("${f##*/}"); else FILES+=("$f"); fi
done
[[ ${FILES[0]:-} == docker-compose.yml ]] ||
  fail "the stack was started from another place (${config_files:-there is no gateway}), not from $ROOT/infra"
[[ " ${FILES[*]} " == *" compose.images.yml "* ]] ||
  fail "the stack runs without infra/compose.images.yml: docs/hosting.md#deploying"

# differ <hashes> <hashes> <service …>: those of the services whose line isn't the same in both
differ() {
  local svc line
  for svc in "${@:3}"; do
    line=$(grep "^$svc " <<<"$2") || line="$svc ?"
    grep -qxF -- "$line" <<<"$1" || echo "$svc"
  done
}

# --- how to start again what runs now: the settings and compose files that give each container the
# fingerprint it has. Usually infra/.env and the checkout; but the checkout can have been pulled, or
# infra/.env edited since.
take() { # <commit> <settings>: data/.deploy/try has that commit's infra/ and these settings, for $now
  rm -rf "${STATE:?}/try"
  mkdir "$STATE/try"
  git_ archive "$1" infra | tar -x -C "$STATE/try"
  cp -p "$2" "$STATE/try/env"
  ENV_FILE=$STATE/try/env env_set OWM_VERSION "$now"
}
# a container that none of the versions knows isn't ours, whatever its label says: left alone
ours=$(compose "$next" "$ENV_FILE" --profile '*' config --services 2>/dev/null) || true
for commit in HEAD "$now"; do
  take "$commit" "$ENV_FILE"
  ours+=$'\n'$(compose "$STATE/try" "$STATE/try/env" --profile '*' config --services 2>/dev/null) || true
done
# (after a failed way back: also those that it couldn't start. Nobody stopped them on purpose)
running=() notes=()
for svc in $({ containers "$SERVICE"; cat "$GIVEN_UP/services" 2>/dev/null || true; } | sort -u); do
  if grep -qxF "$svc" <<<"$ours"; then running+=("$svc"); else notes+=("$svc runs, but is in none of the compose files: left as it is"); fi
done
((${#running[@]})) || fail "docker compose can't read the compose files with infra/.env (nothing changed)"
hashes() { containers "$SERVICE {{.Label \"com.docker.compose.config-hash\"}}"; }
live=$(hashes)
unlike=""
for from in "HEAD $ENV_FILE" "$now $ENV_FILE" "$(cat "$STATE/live/checkout" 2>/dev/null || echo -) $STATE/live/env"; do
  read -r commit env <<<"$from"
  [[ $commit != - ]] || continue
  take "$commit" "$env"
  git_ rev-parse "$commit" >"$STATE/try/checkout"
  try=$(compose "$STATE/try" "$STATE/try/env" --profile '*' config --hash '*' 2>/dev/null) || try=""
  others=$(differ "$try" "$live" "${running[@]}")
  # (when none fits: the first one, what is there now)
  if [[ -z $others || -z $unlike ]]; then
    rm -rf "${STATE:?}/record"
    mv -T "$STATE/try" "$STATE/record"
  fi
  if [[ -z $others ]]; then unlike="" && break; fi
  unlike=${unlike:-${others//$'\n'/, }}
done
[[ -z $unlike ]] || ((anyway)) ||
  fail "going back couldn't restore how $unlike run(s) now: neither infra/.env with the compose files nor the last deploy has these settings. Apply infra/.env first (docker compose … up -d), or --anyway"
record=$STATE/record
if [[ -z $unlike ]]; then keep_live "$record/env" "$(<"$record/checkout")"; fi

# --- which services
cp -p "$ENV_FILE" "$next/env"
ENV_FILE=$next/env env_set OWM_VERSION "$target"
wanted=$(compose "$next" "$next/env" --profile '*' config --hash '*' 2>&1) ||
  fail "the settings aren't complete for the new version: ${wanted##*$'\n'} (nothing changed)"
mapfile -t known < <(cut -d' ' -f1 <<<"$wanted" | sort)
# those of a profile only when one of its services runs
used=$(compose "$next" "$next/env" config --services)
for profile in $(compose "$next" "$next/env" --profile '*' config --profiles); do
  its=$(compose "$next" "$next/env" --profile "$profile" config --services | grep -vxF "$used" || true)
  if grep -qxF "$its" < <(printf '%s\n' "${running[@]}") && [[ -n $its ]]; then used+=$'\n'$its; fi
done
existing=$(containers "$SERVICE" -a)
up=() new=() gone=()
for svc in "${known[@]}"; do
  if [[ " ${running[*]} " == *" $svc "* ]]; then
    up+=("$svc")
  elif ! grep -qxF "$svc" <<<"$used"; then
    continue
  elif grep -qxF "$svc" <<<"$existing"; then
    notes+=("$svc is stopped: left as it is")
  else
    up+=("$svc") new+=("$svc")
  fi
done
for svc in "${running[@]}"; do
  [[ " ${known[*]} " == *" $svc "* ]] || gone+=("$svc")
done
((${#up[@]})) || fail "none of the services that run is in the new version's compose files (nothing changed)"

# what each container's image is now, by name and id
containers '{{.ID}}' | xargs -r docker inspect --format '{{.Config.Image}} {{.Image}}' | sort -u >"$record/images"
rebuilt=$(while read -r name id; do
  [[ $(docker image inspect --format '{{.Id}}' "$name" 2>/dev/null || echo "$id") == "$id" ]] || echo "$name"
done <"$record/images")

if [[ $target == "$now" && $STACK_MIXED == 0 ]]; then
  changed=$(differ "$wanted" "$live" "${running[@]}")
  if [[ -z $changed$rebuilt && ${#new[@]} == 0 ]]; then
    say "$(named "$now") runs already, with the settings of infra/.env: nothing to do"
    exit 0
  fi
  say "$(named "$now") runs already; what changes: ${changed//$'\n'/ } ${rebuilt//$'\n'/ } ${new[*]}"
elif git_ merge-base --is-ancestor "$target" "$now"; then
  say "BACK from $(named "$now") to $(named "$target"), $(git_ rev-list --count "$target..$now") commits"
else
  say "from $(named "$now") to $(named "$target"), $(git_ rev-list --count "$now..$target") commits"
fi
if ((${#new[@]})); then say "new services: ${new[*]}"; fi
if ((${#gone[@]})); then say "not in this version, removed at the end: ${gone[*]}"; fi
if [[ -n $unlike ]]; then say "going back will not restore exactly how $unlike run(s) now"; fi

# --- the steps it asks for
steps=$(new_steps "$ROOT" "$now" "$target")
first=$(grep -E '^- \*\*[0-9-]+, before' <<<"$steps" || true)
if [[ -n $first ]]; then
  say "you must do this before the deploy (docs/server-updates.md):"
  while IFS= read -r line; do say "  $line"; done <<<"$first"
  ((steps_done)) || [[ $mode == check ]] || fail "all done? Then again with --steps-done. (Nothing changed)" 3
fi
while IFS= read -r line; do
  [[ -z $line ]] || notes+=("you must do this now: $line")
done < <(grep -E '^- \*\*[0-9-]+, after' <<<"$steps" || true)

# --- the images
pull=()
for img in $(compose "$next" "$next/env" --profile '*' config --images "${up[@]}" | sort -u); do
  [[ $img != localhost/* ]] || continue # (built on this host: data_needs looks for it)
  there=0
  image_there "$img" || there=$?
  case $there in 1) pull+=("$img") ;; 2) fail "there is no image $img: CI makes them only of some commits of main. Without a version, this script takes the newest that has them" ;; esac
done
if ((${#pull[@]})); then
  free=$(df -B1 --output=avail "$(docker info --format '{{.DockerRootDir}}')" 2>/dev/null | tail -n 1) || free=""
  ((${free:-10000000000} > 5000000000)) || fail "less than 5 GB free where Docker keeps its images: make room first"
  pull_images "${pull[@]}"
fi

# --- the running version is well (else its trouble would look like the new one's)
((anyway)) || answers 90 "${running[@]}" ||
  fail "what runs now isn't well (above), and going back would lead there. Repair it first, or --anyway if this deploy is the repair"

# --- the data, with nothing swapped from here on
[[ $mode == check ]] || hold_data
no_data_script
[[ $(hashes) == "$live" ]] || fail "the services were changed by somebody else meanwhile: nothing changed here, try again"
for f in jobs/region-update/graph-back transit/live.swapping geocoder/index.swapping; do
  [[ ! -e $DATA/$f ]] || fail "a data swap was cut off (data/$f is there): finish that first (docs/hosting.md#updating-data)"
done
mapfile -t all_images < <(compose "$next" "$next/env" --profile '*' config --images "${up[@]}")
data_needs "$DATA" "$next/scripts/data" "$images/geocoder:$target" "${all_images[@]}"
if ((${#required[@]})); then
  say "this version needs data that isn't here:"
  for r in "${required[@]}"; do say "  $r"; done
  say "Nothing changed. Its own scripts make that data: git merge --ff-only $target (no service changes by that), then as above or as in docs/hosting.md#updating-data, then deploy again"
  exit 3
fi
for r in "${recommended[@]}"; do notes+=("data for a feature is missing: $r"); done

if [[ $mode == check ]]; then
  for n in "${notes[@]}"; do say "$n"; done
  say "all checks passed, nothing changed. To deploy: scripts/deploy.sh ${version:+$version }$([[ -z $first ]] || echo --steps-done)"
  exit 0
fi

# ===== the switch ================================================================================
lines() { if (($#)); then printf '%s\n' "$@"; fi; }
cp -p "$ENV_FILE" "$record/env.found"
ENV_FILE=$record/env.found env_set OWM_VERSION "$now"
echo "$now" >"$record/version"
echo "$target" >"$record/target"
date '+%F %T' >"$record/at"
lines "${FILES[@]}" >"$record/files"
lines "${running[@]}" >"$record/services"
lines "${new[@]}" >"$record/new-services"
lines "${gone[@]}" >"$record/gone"
lines "${up[@]}" >"$record/up"
lines "${notes[@]}" >"$record/notes"
sync -f "$record/notes"
mv -T "$record" "$SWITCHING" # (from here on a cut is noticed)
run_alone --switch
