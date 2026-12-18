#!/usr/bin/env bash
# Runs a command in a network namespace of its own: the web e2e tests (`test:e2e`), so that no
# Docker container another worktree starts can drop the app's requests.
#
#   scripts/dev/own-network.sh <command> [args …]
#
# Chrome aborts every request still waiting for a connection (net::ERR_NETWORK_CHANGED) when
# an interface of the machine gains or loses an address. Every Docker container that runs for
# more than a moment does that twice: its veth gets an IPv6 link-local address at the start and
# loses it at the end. So does every Docker network that is created or removed. Chrome has no
# switch for it. A dropped module of the app left a test on the boot screen or without the view
# it opened (measured: docs/development.md#e2e-and-docker).
#
# The command becomes this process, in a user and network namespace of its own (unshare; root
# there, the files it writes are still yours): its signals and exit status are its own. pasta
# (package `passt`) connects that namespace from outside before the command starts, with a
# copy of the network taken then, which nothing on the host changes, and leaves when this
# process ends (what it started and left behind loses the network then). The host's
# TCP ports listening on 127.0.0.1 are forwarded in (the gateway on :8080, a dev server that
# runs already); the internet works through pasta too. Ports that open inside are not
# forwarded out.
#
# Runs the command as it is, with a warning, where that isn't possible: not Linux, no pasta,
# no unprivileged user namespaces. In CI (CI set) and with OWM_OWN_NETWORK=0 it runs it as it
# is, silently. The command sees OWM_OWN_NETWORK=1 inside a namespace, 0 without one (a nested
# call runs its command directly; e2e/global-setup.ts warns when neither is set).
set -euo pipefail

(($#)) || { echo "usage: own-network.sh <command> [args …]" >&2; exit 64; }

if [[ -n ${CI:-} || ${OWM_OWN_NETWORK:-} == 0 || ${OWM_OWN_NETWORK:-} == 1 ]]; then
  exec "$@"
fi

without() {
  echo "own-network.sh: $1: running without a network of its own. A Docker container" \
    "starting or stopping can make Chrome drop requests (ERR_NETWORK_CHANGED)." >&2
  OWM_OWN_NETWORK=0 exec "${@:2}"
}
[[ $(uname -s) == Linux ]] && command -v pasta >/dev/null ||
  without "no pasta here (package passt)" "$@"
unshare --user --map-root-user --net true 2>/dev/null ||
  without "no unprivileged user namespaces here" "$@"

# The namespace's process tells the helper it is there, and starts the command once pasta has
# connected it ("go"): a fifo each, no polling.
gate=$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/own-network.XXXXXX")
mkfifo "$gate/ready" "$gate/go"
{
  read -r _ <"$gate/ready"
  # -4: a forwarded port listening on IPv6 too would be accepted inside and then reset,
  # instead of refused. -t/-u none: nothing listening inside takes a port on the host.
  # $$: this process, which the exec below turns into the namespace's.
  if pasta --config-net --quiet --ipv4-only -t none -u none -T auto "$$" 2>"$gate/error"; then
    echo go >"$gate/go"
  else
    echo fail >"$gate/go"
  fi
} </dev/null >/dev/null &

export OWM_OWN_NETWORK=1
# No IPv6 on the interface pasta adds: its link-local address would appear a moment after the
# command started, and Chrome would drop its first requests for it. (Root of the namespace can
# set that; loopback keeps ::1.)
exec unshare --user --map-root-user --net -- bash -c '
  gate=$1 && shift
  echo 1 >/proc/sys/net/ipv6/conf/default/disable_ipv6
  echo >"$gate/ready"
  read -r answer <"$gate/go"
  if [[ $answer != go ]]; then
    echo "own-network.sh: pasta could not connect the namespace: $(<"$gate/error")." \
      "OWM_OWN_NETWORK=0 runs the command without one." >&2
    rm -r "$gate"
    exit 70
  fi
  rm -r "$gate"
  exec "$@"' own-network "$gate" "$@"
