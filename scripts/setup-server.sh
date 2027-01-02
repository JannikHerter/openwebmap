#!/usr/bin/env bash
# Sets up a fresh Debian 13 server as the serve host (docs/hosting.md#setting-up-the-server):
# updates, a user "owm" for the stack, ssh with keys only, a firewall, automatic security
# updates and Docker. Run as root on the server, once your key logs you in as root:
#
#   ssh root@<server> 'bash -s' < scripts/setup-server.sh
#
# Safe to run again. Afterwards log in as owm@<server> for everything else.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
[[ $(id -u) == 0 ]] || { echo "run as root" >&2; exit 1; }
[[ -s /root/.ssh/authorized_keys ]] || { echo "no key in /root/.ssh/authorized_keys: password logins are about to be turned off" >&2; exit 1; }
log() { echo "==> $*"; }

log "packages"
host="${OWM_HOSTNAME:-openwebmap}"
hostnamectl set-hostname "$host"
# resolvable (sudo warns otherwise), and kept: cloud-init in the hoster's image resets it at boot
grep -qw "$host" /etc/hosts || echo "127.0.1.1 $host" >>/etc/hosts
if [[ -d /etc/cloud/cloud.cfg.d ]]; then
  printf '%s\n' "# keep the hostname set by scripts/setup-server.sh" "preserve_hostname: true" \
    >/etc/cloud/cloud.cfg.d/99-openwebmap.cfg
fi
apt-get update -q
apt-get full-upgrade -yq
apt-get install -yq --no-install-recommends ca-certificates curl gnupg git rsync nftables \
  unattended-upgrades apt-listchanges sudo htop zstd xz-utils python3

log "user owm"
# uid 1000 as on a typical dev machine: the data scripts write files as the host user
id owm >/dev/null 2>&1 || useradd -m -u 1000 -s /bin/bash owm
install -d -m 700 -o owm -g owm /home/owm/.ssh
install -m 600 -o owm -g owm /root/.ssh/authorized_keys /home/owm/.ssh/authorized_keys
# owm's systemd user timers (the daily timetable refresh) run without anyone logged in
loginctl enable-linger owm

log "ssh: keys only"
cat >/etc/ssh/sshd_config.d/10-openwebmap.conf <<'CONF'
# keys only (scripts/setup-server.sh). A lost key: the hoster's panel can set a root password
# and show the screen (netcup: Access → Set Root Password, Screen).
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
CONF
sshd -t
systemctl reload ssh
# no password works anywhere then (also not on the hoster's console until one is set there)
passwd -l root >/dev/null

log "firewall"
cat >/etc/nftables.conf <<'CONF'
#!/usr/sbin/nft -f
# OpenWebMap host firewall (scripts/setup-server.sh). Only our own table: no "flush ruleset",
# which would also delete Docker's rules. Containers' published ports go through Docker's own
# (forward) rules; compose publishes only 80/443 publicly, everything else on 127.0.0.1.
table inet openwebmap
delete table inet openwebmap
table inet openwebmap {
  chain input {
    type filter hook input priority filter; policy drop;
    ct state established,related accept
    ct state invalid drop
    iif lo accept
    # our containers talking to the host
    iifname { "docker0", "br-*" } accept
    meta l4proto icmp accept
    # IPv6 needs ICMPv6 (neighbour discovery, path MTU)
    meta l4proto ipv6-icmp accept
    tcp dport 22 accept
    tcp dport { 80, 443 } accept
    # HTTP/3
    udp dport 443 accept
  }
}
CONF
nft -c -f /etc/nftables.conf
install -d /etc/systemd/system/nftables.service.d
cat >/etc/systemd/system/nftables.service.d/openwebmap.conf <<'CONF'
# stopping or restarting must not flush the whole rule set: Docker's rules live there too
[Service]
ExecStop=
ExecStop=-/usr/sbin/nft delete table inet openwebmap
CONF
systemctl daemon-reload
systemctl enable nftables >/dev/null 2>&1
systemctl restart nftables

log "automatic security updates"
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
CONF
cat >/etc/apt/apt.conf.d/52openwebmap-upgrades <<'CONF'
// no automatic reboots: a kernel update waits for a reboot we choose (/var/run/reboot-required)
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
CONF
systemctl enable --now apt-daily.timer apt-daily-upgrade.timer >/dev/null

log "docker"
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
# Docker's release key (https://docs.docker.com/engine/install/debian/)
gpg --show-keys --with-colons /etc/apt/keyrings/docker.asc 2>/dev/null |
  grep '^fpr:::::::::9DC858229FC7DD38854AE2D88D81803C0EBFCD88:' >/dev/null ||
  { echo "unexpected key at download.docker.com" >&2; exit 1; }
cat >/etc/apt/sources.list.d/docker.sources <<CONF
Types: deb
URIs: https://download.docker.com/linux/debian
Suites: $(. /etc/os-release && echo "$VERSION_CODENAME")
Components: stable
Signed-By: /etc/apt/keyrings/docker.asc
CONF
install -d /etc/docker
# real client addresses for IPv6 too: no userland proxy in between (docs/hosting.md)
[[ -s /etc/docker/daemon.json ]] || echo '{ "userland-proxy": false }' >/etc/docker/daemon.json
apt-get update -q
apt-get install -yq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
usermod -aG docker owm

docker version --format 'docker {{.Server.Version}}'
docker compose version
log "done: log in as owm@$(hostname -I | awk '{print $1}')"
