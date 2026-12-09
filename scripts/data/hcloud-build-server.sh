#!/usr/bin/env bash
# Optional helper for remote-build.sh: a temporary Hetzner Cloud server for the monthly
# data build, billed by the hour (CPX62, 16 vCPU / 32 GB / 640 GB: €0.18–0.21/h, so a ~2 h
# build is < €1). Needs the hcloud CLI (https://github.com/hetznercloud/cli) and a project
# API token.
#
#   scripts/data/hcloud-build-server.sh create       create + set up; prints the IPv4 address
#   scripts/data/hcloud-build-server.sh ip           print the address of the existing server
#   scripts/data/hcloud-build-server.sh known-hosts  print the path of its pinned known_hosts
#   scripts/data/hcloud-build-server.sh delete       delete it (only a server this script made)
#
#   host=$(scripts/data/hcloud-build-server.sh create)
#   BUILD_KNOWN_HOSTS=$(scripts/data/hcloud-build-server.sh known-hosts) \
#     scripts/data/remote-build.sh "owm@$host" <serve-host>
#   scripts/data/hcloud-build-server.sh delete
#
# The server's SSH host key is generated here and handed to it in its cloud-init data, so
# the first connection is already verified (no trust-on-first-use against a recycled IP);
# it lives in ~/.local/state/openwebmap/hcloud-<name>/ until delete.
#
# Delete the server when the build is done: it costs money for every hour it exists, also
# when switched off.
#
# Environment:
#   HCLOUD_TOKEN        API token of the Hetzner Cloud project (required; read by hcloud)
#   HCLOUD_SSH_KEY      name or id of an SSH key in that project (required for create)
#   HCLOUD_SERVER_NAME  default owm-build
#   HCLOUD_TYPE         default cpx62 (32 GB, 640 GB disk: the Valhalla build and the
#                       geocoder import peak at ~18 GB together, the MOTIS import at ~11 GB
#                       after them). Check `hcloud server-type list` for availability.
#   HCLOUD_LOCATION     default nbg1 (hel1 is cheaper for some types)
#   HCLOUD_IMAGE        default ubuntu-24.04
#
# The server gets Docker (with compose), rsync (with rrsync), python3, Node 24, an 8 GB swap
# file as a safety net, and a user "owm" (uid 1000, in the docker group) with root's SSH keys.
set -euo pipefail

NAME="${HCLOUD_SERVER_NAME:-owm-build}"
LABEL="openwebmap=build"
STATE="${XDG_STATE_HOME:-$HOME/.local/state}/openwebmap/hcloud-$NAME"
KNOWN_HOSTS="$STATE/known_hosts"
cmd="${1:-}"
command -v hcloud >/dev/null || { echo "hcloud CLI not found (https://github.com/hetznercloud/cli)" >&2; exit 1; }
[[ -n "${HCLOUD_TOKEN:-}" ]] || { echo "HCLOUD_TOKEN is not set" >&2; exit 1; }
log() { echo "==> $(date +%H:%M:%S) $*" >&2; }

cloud_init() {
  cat <<'YAML'
#cloud-config
package_update: true
# our host key (see the header) instead of freshly generated ones
ssh_deletekeys: true
ssh_genkeytypes: []
ssh_keys:
  ed25519_private: |
YAML
  sed 's/^/    /' "$STATE/host_ed25519"
  echo "  ed25519_public: $(cat "$STATE/host_ed25519.pub")"
  cat <<'YAML'
packages: [docker.io, docker-compose-v2, rsync, python3, curl, xz-utils, zstd, unzip]
users:
  - default
  - name: owm
    uid: 1000
    groups: [docker]
    shell: /bin/bash
swap:
  filename: /swapfile
  size: 8G
runcmd:
  - install -d -m 700 -o owm -g owm /home/owm/.ssh
  - install -m 600 -o owm -g owm /root/.ssh/authorized_keys /home/owm/.ssh/authorized_keys
  - systemctl enable --now docker
  # rrsync (restricted rsync for the serve host's pull key, remote-build.sh) ships with rsync
  - command -v rrsync || { f=$(ls /usr/share/doc/rsync/scripts/rrsync* | head -1); case $f in *.gz) zcat "$f" ;; *) cat "$f" ;; esac > /usr/local/bin/rrsync; chmod 755 /usr/local/bin/rrsync; }
  # Node 24 (the data scripts run .ts files directly), checked against nodejs.org's sums
  - |
    set -e
    base=https://nodejs.org/dist/latest-v24.x
    curl -fsSL "$base/SHASUMS256.txt" -o /tmp/node-sums
    file=$(awk '/linux-x64\.tar\.xz$/ {print $2}' /tmp/node-sums)
    curl -fsSL "$base/$file" -o "/tmp/$file"
    (cd /tmp && grep " $file\$" node-sums | sha256sum -c -)
    tar -xJf "/tmp/$file" -C /usr/local --strip-components=1
YAML
}

ip() { hcloud server ip "$NAME"; }
SSH=(ssh -o BatchMode=yes -o "UserKnownHostsFile=$KNOWN_HOSTS" -o StrictHostKeyChecking=yes)

case "$cmd" in
  create)
    [[ -n "${HCLOUD_SSH_KEY:-}" ]] || { echo "HCLOUD_SSH_KEY is not set" >&2; exit 1; }
    if hcloud server describe "$NAME" >/dev/null 2>&1; then
      echo "server $NAME exists already ($(ip)); delete it first or set HCLOUD_SERVER_NAME" >&2
      exit 1
    fi
    rm -rf "$STATE"
    mkdir -p "$STATE"
    chmod 700 "$STATE"
    ssh-keygen -q -t ed25519 -N '' -C "$NAME" -f "$STATE/host_ed25519"
    log "creating $NAME (${HCLOUD_TYPE:-cpx62} in ${HCLOUD_LOCATION:-nbg1}) — remember to delete it"
    hcloud server create --name "$NAME" --type "${HCLOUD_TYPE:-cpx62}" \
      --image "${HCLOUD_IMAGE:-ubuntu-24.04}" --location "${HCLOUD_LOCATION:-nbg1}" \
      --ssh-key "$HCLOUD_SSH_KEY" --label "$LABEL" \
      --user-data-from-file <(cloud_init) >&2
    addr="$(ip)"
    echo "$addr $(cat "$STATE/host_ed25519.pub")" >"$KNOWN_HOSTS"
    log "waiting for SSH and cloud-init on $addr"
    for _ in $(seq 1 60); do
      "${SSH[@]}" -o ConnectTimeout=5 "root@$addr" true 2>/dev/null && break
      sleep 5
    done
    # exit code 2: finished with recoverable errors ("degraded"), e.g. a deprecated key
    code=0
    "${SSH[@]}" "root@$addr" cloud-init status --wait >&2 || code=$?
    if [[ $code == 2 ]]; then
      echo "WARNING: cloud-init finished with warnings on $addr (cloud-init status --long)" >&2
    elif [[ $code != 0 ]]; then
      echo "cloud-init failed on $addr (server kept; check /var/log/cloud-init-output.log)" >&2
      exit 1
    fi
    "${SSH[@]}" "owm@$addr" 'docker compose version && node --version && command -v rrsync && command -v unzip' >&2
    log "ready: owm@$addr"
    echo "$addr"
    ;;
  ip) ip ;;
  known-hosts) echo "$KNOWN_HOSTS" ;;
  delete)
    # only delete what create made (label), never another server of the project
    if [[ "$(hcloud server describe "$NAME" -o format='{{index .Labels "openwebmap"}}' 2>/dev/null)" != build ]]; then
      echo "no server $NAME with label $LABEL" >&2
      exit 1
    fi
    log "deleting $NAME"
    hcloud server delete "$NAME" >&2
    rm -rf "$STATE"
    ;;
  *)
    sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2
    exit 1
    ;;
esac
