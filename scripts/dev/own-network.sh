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
# copy of the network taken then, which nothing on the host changes, and is stopped when this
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

# pasta notices by itself when the namespace's process has ended, by watching its /proc/<pid>/ns.
# Fedora's SELinux policy denies pasta opening that folder, and it gives up ("netns dir open:
# Permission denied"), though it may connect the namespace. So the helper below watches the
# process instead and stops pasta. That needs util-linux's `PID:inode` ids (getino, 2.42), which
# never name another process that got the same PID later. Without them pasta watches itself.
watched=$(getino -p "$$" 2>/dev/null) && env kill -0 "$watched" 2>/dev/null &&
  command -v waitpid >/dev/null || watched=

# The helper connects the namespace once its process says it is there, and answers "go". A
# session of its own: it has to outlive a kill of the command's process group to stop pasta.
# Pipes: when one side dies before the command starts, the other one's read ends.
coproc HELPER {
  exec setsid bash -c '
    set -e
    pid=$1 watched=$2
    read -r _
    # --ipv4-only: a forwarded port listening on IPv6 too would be accepted inside and then
    # reset, instead of refused. -t/-u none: nothing listening inside takes a port on the host.
    connect=(pasta --config-net --quiet --ipv4-only -t none -u none -T auto)
    if [[ -z $watched ]]; then
      "${connect[@]}" "$pid" </dev/null >/dev/null
      echo go
      exit
    fi
    dir=$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/own-network.XXXXXX")
    pasta=
    stop() {
      [[ -z $pasta ]] || env kill "$pasta" 2>/dev/null || :
      rm -r "$dir"
    }
    trap stop EXIT
    "${connect[@]}" --no-netns-quit --pid "$dir/pid" "$pid" </dev/null >/dev/null
    pasta=$(getino -p "$(<"$dir/pid")")
    trap "" PIPE # the command was killed meanwhile: still stop pasta
    echo go || :
    waitpid "$watched" 2>/dev/null || : # fails if it has ended already
  ' own-network-helper "$$" "$watched"
}
# Bash closes a coprocess's pipes on exec: open them again, for the namespace's process.
exec {answers}<"/dev/fd/${HELPER[0]}" {requests}>"/dev/fd/${HELPER[1]}"

export OWM_OWN_NETWORK=1
# No IPv6 on the interface pasta adds: its link-local address would appear a moment after the
# command started, and Chrome would drop its first requests for it. (Root of the namespace can
# set that; loopback keeps ::1.)
exec unshare --user --map-root-user --net -- bash -c '
  answers=$1 requests=$2 && shift 2
  echo 1 >/proc/sys/net/ipv6/conf/default/disable_ipv6
  echo ready >&"$requests"
  read -r answer <&"$answers"
  if [[ $answer != go ]]; then
    echo "own-network.sh: pasta could not connect the namespace." \
      "OWM_OWN_NETWORK=0 runs the command without one." >&2
    exit 70
  fi
  exec {answers}<&- {requests}>&-
  exec "$@"' own-network "$answers" "$requests" "$@"
