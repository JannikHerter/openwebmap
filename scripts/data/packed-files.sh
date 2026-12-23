#!/usr/bin/env bash
# Keeps the large read-only files of a data folder packed on the disk (ADR 0022): in
# <dir>/packed.erofs, a read-only file system in one file, mounted on <dir>/packed. The files'
# own names are symbolic links into it, so everything that opens, maps or reads them works as
# before, and the kernel unpacks what is read (docs/hosting.md#packed-data-files).
#
#   scripts/data/packed-files.sh pack <dir> <file>...   # files in <dir>, given by name
#   scripts/data/packed-files.sh unpack <dir>...        # plain files again
#   scripts/data/packed-files.sh drop <dir>...          # rm -rf, unmounting it first
#
# `pack` is run by the swaps on the staged folder (build-routing.sh, swap-staged.sh). It only
# does something on a host where scripts/setup-packed-files.sh ran, and a plain file goes only
# once its packed copy is mounted and has been compared with it: if anything fails before, the
# plain files stay and it exits 1 (the caller goes on with them). Run again after an
# interruption, it goes on where it was. The folder can be renamed while it is mounted.
#
# PACK_GRAPH=0 and PACK_TIMETABLES=0 (environment, else infra/.env) keep these files plain: with
# too little memory for the pages in use, plain ones are faster. For the next swap; `unpack`
# does it to the live ones.
#
# For tests: PACKED_FILES_HELPER (instead of `sudo owm-packed-files`).
set -euo pipefail

HELPER=/usr/local/sbin/owm-packed-files
if [[ -n ${PACKED_FILES_HELPER:-} ]]; then helper=("$PACKED_FILES_HELPER")
elif [[ $(id -u) == 0 ]]; then helper=("$HELPER")
else helper=(sudo -n "$HELPER"); fi

wanted() { # <dir>: does this host want its files packed?
  local name=PACK_TIMETABLES value env
  [[ ${1##*/} != valhalla* ]] || name=PACK_GRAPH
  env="$(dirname "$0")/../../infra/.env"
  value="${!name:-}"
  if [[ -z $value && -f $env ]]; then value="$(sed -n "s/^$name=//p" "$env" | tail -n 1 | tr -d "\"'")"; fi
  [[ ${value%%[ #]*} != 0 ]] || { echo "==> $name=0: $1 stays unpacked"; return 1; }
}

# at a low priority: on a serving box the live services come first
gently() { nice -n 10 ionice -c 3 "$@"; }

pack() {
  local dir=$1 name plain=() free size=0
  shift
  if [[ -z ${PACKED_FILES_HELPER:-} && ! -x $HELPER ]]; then return 0; fi
  for name in "$@"; do
    # (small files stay: they cost nothing, and many are read once)
    if [[ -f $dir/$name && ! -L $dir/$name ]] && (($(stat -c %s "$dir/$name") >= 1 << 20)); then plain+=("$name"); fi
  done
  ((${#plain[@]})) || return 0
  "${helper[@]}" check || { echo "$HELPER doesn't work here: run scripts/setup-packed-files.sh as root" >&2; return 1; }
  rm -rf "$dir/packed.src" "$dir/packed.erofs.part"
  if ! wanted "$dir"; then
    [[ ! -f $dir/packed.erofs ]] || discard "$dir"
    return 0
  fi
  if [[ ! -f $dir/packed.erofs ]]; then
    for name in "${plain[@]}"; do size=$((size + $(stat -c %s "$dir/$name"))); done
    free=$(df -B1 --output=avail "$dir" | tail -1)
    ((free > size)) || { echo "not enough free disk to pack $dir" >&2; return 1; }
    echo "==> $(date +%H:%M:%S) packing ${plain[*]} in $dir ($((size >> 20)) MB)"
    mkdir "$dir/packed.src"
    for name in "${plain[@]}"; do ln "$dir/$name" "$dir/packed.src/$name"; done
    # 4 KiB clusters: a page fault unpacks no more than it needs, and larger ones save only 1 %.
    # --workers=0: with worker threads mkfs collects the whole packed image in memory.
    # Extended inodes keep each file's time (Valhalla's name for the graph: tileset_last_modified).
    gently mkfs.erofs --quiet -zzstd,level=3 -C4096 --workers=0 --all-root -Eforce-inode-extended \
      "$dir/packed.erofs.part" "$dir/packed.src" >/dev/null || { rm -rf "$dir/packed.src" "$dir/packed.erofs.part"; return 1; }
    rm -rf "$dir/packed.src"
    sync "$dir/packed.erofs.part"
    mv -T "$dir/packed.erofs.part" "$dir/packed.erofs"
  fi
  mkdir -p "$dir/packed"
  "${helper[@]}" mount "$dir" || { discard "$dir"; return 1; }
  # all of them before the first plain one goes
  for name in "${plain[@]}"; do
    if ! gently cmp "$dir/$name" "$dir/packed/$name" ||
      [[ $(stat -c '%s %y' "$dir/$name") != "$(stat -c '%s %y' "$dir/packed/$name")" ]]; then
      echo "$dir/packed/$name isn't $dir/$name" >&2
      discard "$dir"
      return 1
    fi
  done
  for name in "${plain[@]}"; do
    ln -sfn "packed/$name" "$dir/packed.link"
    mv -fT "$dir/packed.link" "$dir/$name"
  done
  echo "    $(date +%H:%M:%S) now $(($(stat -c %s "$dir/packed.erofs") >> 20)) MB"
}

# after a failed `pack`: the image goes, unless a file is only in there (an earlier run's)
discard() {
  if [[ -n $(find "$1" -maxdepth 1 -type l -lname 'packed/*' -print -quit) ]]; then return 0; fi
  "${helper[@]}" unmount "$1" || return 0
  rm -f "$1/packed.erofs"
  rmdir "$1/packed" || true
}

unpack() {
  local dir=$1 link name
  [[ -f $dir/packed.erofs ]] || return 0
  "${helper[@]}" mount "$dir"
  while IFS= read -r -d '' link; do
    name=${link##*/}
    echo "==> unpacking $dir/$name"
    gently cp --preserve=timestamps "$dir/packed/$name" "$dir/$name.part"
    mv -fT "$dir/$name.part" "$dir/$name"
  done < <(find "$dir" -maxdepth 1 -type l -lname 'packed/*' -print0)
  "${helper[@]}" unmount "$dir"
  rm -f "$dir/packed.erofs"
  rmdir "$dir/packed"
}

drop() {
  if [[ -f $1/packed.erofs ]]; then "${helper[@]}" unmount "$1" || return 1; fi
  rm -rf "$1"
}

what=${1:-}
[[ $# -ge 2 ]] && shift || what=""
case "$what" in
  pack) [[ $# -ge 2 ]] || { echo "usage: $0 pack <dir> <file>..." >&2; exit 1; }; pack "$@" ;;
  unpack | drop) for dir in "$@"; do "$what" "$dir"; done ;;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 1 ;;
esac
