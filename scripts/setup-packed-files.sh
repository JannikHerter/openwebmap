#!/usr/bin/env bash
# Lets this host keep the largest read-only data files packed (docs/hosting.md#packed-data-files,
# ADR 0022): the routing graph takes 43 % of its size on the disk, the timetables 24 %. Run once
# as root in the serving checkout, again after a change of this script:
#
#   ssh root@<server> 'cd /home/owm/openwebmap && scripts/setup-packed-files.sh'
#
# Nothing is packed by it: the next swap of a routing graph or a timetable packs the new files
# (scripts/data/packed-files.sh). It installs
#   - erofs-utils (mkfs.erofs, which packs), and fuse3 with python3-fusepy, with which the monthly
#     update packs the graph while it downloads (scripts/data/pack-stream.py)
#   - /usr/local/sbin/owm-packed-files, which mounts and unmounts <dir>/packed.erofs on
#     <dir>/packed for the graph's and the timetables' folders in this checkout's data/,
#     read-only, and does nothing else
#   - a sudo rule: the owner of data/ may run it without a password
#   - owm-packed-files.service: mounts them at boot, before Docker starts the containers
#
# To undo it, unpack what is packed first (as the owner of data/):
#   scripts/data/packed-files.sh unpack data/valhalla data/transit/live
#   (as root) systemctl disable owm-packed-files; rm /etc/sudoers.d/owm-packed-files \
#     /usr/local/sbin/owm-packed-files /etc/systemd/system/owm-packed-files.service
set -euo pipefail
[[ $(id -u) == 0 ]] || { echo "run as root" >&2; exit 1; }
cd "$(dirname "$0")/.."
[[ -d data ]] || { echo "no data/ here: run it in the serving checkout" >&2; exit 1; }
data="$(realpath data)"
owner="$(stat -c %U "$data")"
[[ $data =~ ^[A-Za-z0-9/._-]+$ && $owner =~ ^[a-z_][a-z0-9_-]*$ ]] || { echo "can't use the path $data or its owner $owner" >&2; exit 1; }

if ! modprobe erofs || ! grep -qw erofs /proc/filesystems; then
  echo "this kernel has no EROFS: the data files stay as they are" >&2
  exit 1
fi
if ! { command -v mkfs.erofs && command -v fusermount3 && python3 -I -c 'import fusepy'; } >/dev/null 2>&1; then
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-install-recommends erofs-utils fuse3 python3-fusepy
fi

helper=/usr/local/sbin/owm-packed-files
{
  printf '#!/usr/bin/env bash\nDATA=%q\n' "$data"
  cat <<'HELPER'
# Installed by OpenWebMap's scripts/setup-packed-files.sh (edit it there):
#   owm-packed-files check | all | mount <dir> | unmount <dir>
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
# Only the routing graph's and the timetables' own folders (and .next, .old … of them), whose
# images this host made itself. Never others: what the timetable upload's key can write
# (data/transit/upload) must not be mounted.
ours() { # the folder's real path
  local dir
  dir="$(realpath -e -- "$1")"
  [[ -d $dir && ($dir =~ ^"$DATA"/valhalla[a-z.-]*$ || $dir =~ ^"$DATA"/transit/live[a-z.]*$) ]] ||
    { echo "not a folder with packed files: $1" >&2; return 1; }
  echo "$dir"
}
mount_dir() {
  local image="$1/packed.erofs" on="$1/packed" options=ro,nosuid,nodev,noexec loop status=0
  [[ -f $image && ! -L $image && -d $on && ! -L $on ]] || { echo "no $image or $on" >&2; return 1; }
  if mountpoint -q "$on"; then return 0; fi
  # directio: only the unpacked pages stay in memory, not the packed ones too
  if ! mount -t erofs -o "$options,directio" "$image" "$on" 2>/dev/null; then
    # (a kernel or file system without that: the same through a loop device)
    loop="$(losetup --find --show --read-only --direct-io=on "$image")" || return 1
    mount -t erofs -o "$options" "$loop" "$on" || status=1
    # (goes with the mount, now if there is none)
    losetup --detach "$loop"
  fi
  # Reads where each block lies in the image (5 MB for a graph of 8 GB, half a second), or the
  # first reads of a file would each wait for a piece of it first.
  filefrag "$on"/* >/dev/null 2>&1 || true
  return $status
}
case "${1:-}" in
  check) modprobe erofs ;;
  all)
    status=0
    for image in "$DATA"/valhalla*/packed.erofs "$DATA"/transit/live*/packed.erofs; do
      [[ -e $image ]] || continue
      { dir="$(ours "${image%/*}")" && mount_dir "$dir"; } || status=1
    done
    exit $status ;;
  mount) dir="$(ours "${2:?}")"; mount_dir "$dir" ;;
  unmount)
    dir="$(ours "${2:?}")"
    # (--lazy: a process that still reads from it keeps it until it is done)
    if mountpoint -q "$dir/packed"; then umount "$dir/packed" 2>/dev/null || umount --lazy "$dir/packed"; fi ;;
  *) echo "usage: $0 check | all | mount <dir> | unmount <dir>" >&2; exit 1 ;;
esac
HELPER
} >"$helper.new"
chmod 755 "$helper.new"
mv "$helper.new" "$helper"

if [[ $owner != root ]]; then
  echo "$owner ALL=(root) NOPASSWD: $helper" >/etc/sudoers.d/owm-packed-files.new
  chmod 440 /etc/sudoers.d/owm-packed-files.new
  visudo -cqf /etc/sudoers.d/owm-packed-files.new
  mv /etc/sudoers.d/owm-packed-files.new /etc/sudoers.d/owm-packed-files
fi

cat >/etc/systemd/system/owm-packed-files.service <<UNIT
[Unit]
Description=OpenWebMap: mount the packed data files
RequiresMountsFor=$data
Before=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$helper all

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable owm-packed-files.service
systemctl restart owm-packed-files.service
echo "==> ready: the next swap of a routing graph or timetable packs it"
