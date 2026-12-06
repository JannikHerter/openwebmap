#!/usr/bin/env bash
# Makes a fresh git worktree of this repo ready to build and test:
#
#   scripts/dev/setup-worktree.sh
#
# - Node: switches to the version in .nvmrc when nvm is installed (for this script only),
#   warns when `node -v` doesn't match it.
# - `pnpm install --frozen-lockfile`, and the Chromium of the web app's e2e tests (a no-op
#   when it is installed already).
# - Copies the main checkout's `.env` and `infra/.env` when the worktree has none.
# - Links the large, read-mostly folders of data/ to the main checkout's data/ (tens of GB:
#   map tiles, routing graph, search index, timetables …). Folders a service writes its own
#   state to stay per worktree (see OWN below).
#
# Safe to run again: it never replaces a file or a non-empty folder in the worktree (only
# an empty folder, e.g. one Docker made, is replaced by its link) and never changes anything
# in the main checkout. The main checkout is the first entry of `git worktree list`; run in
# the main checkout itself, the script only installs.
#
# The links mean a data script (download.sh, import-*.sh, build-*.sh, update-region.sh) run
# in a worktree changes the data the Docker stack serves. Run those in the main checkout.
set -euo pipefail

# Shared with the main checkout: inputs and the data the Docker stack serves. Their writers
# are the data scripts, and the services that do write here (traffic.tar, MOTIS' data) take
# their locks inside these folders, so a lock taken in one checkout holds for all of them.
SHARED=(
  assets               # map fonts (a git checkout of its own; T3 Code makes one per worktree)
  bin                  # pmtiles
  osm                  # OSM extracts, boundaries
  photon               # Photon dumps: input of import-geocoder.sh and the geocoder eval
  geocoder             # search index
  geocoder-eval        # the geocoder eval's query set
  tiles                # basemap, terrain, overlays, offline regions
  valhalla             # routing graph + traffic.tar (and traffic.tar.lock)
  valhalla-elevation   # elevation tiles
  transit              # timetables, MOTIS' data (and the transit lock, data/transit/.lock)
  transit.street-graph # the old MOTIS setup with its own street graph, for comparisons
  lez                  # low-emission zones
  overlays             # build-overlays.sh's work folder
  offline-search       # offline search indexes of the Android app's eval
  offline-wiki         # Wikipedia texts cache of build-offline.sh
)
# Per worktree, created empty: the traffic service's state (match cache) and the places
# service's cache. A branch may change what is written there, and the Docker services of
# the main checkout use theirs. (Created here so a `docker compose up` doesn't make them
# owned by root.)
OWN=(traffic places-cache)

note() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }

root="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
cd "$root"
main="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
if [[ -z $main || ! -d $main ]]; then
  warn "can't find the main checkout in 'git worktree list'"
  main="$root"
fi
is_main=0
[[ "$(realpath "$main")" == "$(realpath "$root")" ]] && is_main=1

# --- Node ------------------------------------------------------------------------------
want="$(tr -d ' \nv' <.nvmrc)"
nvm_sh="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
if [[ -s $nvm_sh ]]; then
  # nvm isn't written for `set -eu`
  set +eu
  # shellcheck source=/dev/null
  . "$nvm_sh" --no-use
  nvm use >/dev/null 2>&1 || warn "'nvm use' failed: install Node $want with 'nvm install $want'"
  set -eu
fi
have="$(node -v 2>/dev/null || true)"
have="${have#v}"
if [[ -z $have ]]; then
  warn "no node on PATH (.nvmrc wants $want)"
  exit 1
elif [[ $have != "$want" && $have != "$want".* ]]; then
  warn "node -v is $have, .nvmrc wants $want ('nvm use' in your shell)"
fi
if ! command -v pnpm >/dev/null; then
  warn "no pnpm for Node $have: 'npm i -g pnpm' (package.json pins the version)"
  exit 1
fi

# --- dependencies ------------------------------------------------------------------------
note "== pnpm install (Node $have, pnpm $(pnpm -v))"
pnpm install --frozen-lockfile
note "== Playwright's Chromium (e2e tests)"
pnpm --filter @openwebmap/web exec playwright install chromium ||
  warn "couldn't install Playwright's Chromium; the e2e tests need it"

if [[ $is_main == 1 ]]; then
  note "== this is the main checkout: nothing to link"
  exit 0
fi

# --- local config ------------------------------------------------------------------------
for f in .env infra/.env; do
  if [[ -e $main/$f && ! -e $f && ! -L $f ]]; then
    cp -p "$main/$f" "$f"
    note "copied $f from the main checkout"
  fi
done

# --- data/ -------------------------------------------------------------------------------
note "== data/ (links to $main/data)"
if [[ -L data ]]; then
  warn "data/ is itself a link ($(readlink data)): left alone, nothing linked"
  exit 1
fi
mkdir -p data
linked=() kept=() missing=()
for name in "${SHARED[@]}"; do
  src="$main/data/$name" dst="data/$name"
  if [[ ! -e $src ]]; then
    missing+=("$name")
  elif [[ -L $dst ]]; then
    if [[ "$(readlink "$dst")" == "$src" ]]; then
      linked+=("$name")
    else
      warn "$dst links to $(readlink "$dst"), left alone"
      kept+=("$name")
    fi
  elif [[ -e $dst ]] && ! { [[ -d $dst ]] && rmdir "$dst" 2>/dev/null; }; then
    kept+=("$name") # a real file or folder of this worktree
  else
    ln -s "$src" "$dst"
    linked+=("$name")
  fi
done
for name in "${OWN[@]}"; do
  [[ -e data/$name || -L data/$name ]] || mkdir "data/$name"
done

note "linked:          ${linked[*]:-(none)}"
note "worktree's own:  ${kept[*]:+${kept[*]} }${OWN[*]}"
if [[ ${#missing[@]} -gt 0 ]]; then note "not in the main checkout: ${missing[*]}"; fi
note "== done. Data scripts (download, import-*, build-*, update-region) change the shared data: run them in $main"
