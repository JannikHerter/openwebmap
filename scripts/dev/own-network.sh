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
# Inside, the command sees a copy of the network taken at the start (pasta, package `passt`),
# which nothing on the host changes. The host's TCP ports are forwarded in over IPv4 as pasta
# finds them listening: the gateway on :8080, a dev server that runs already. The internet
# works through pasta too. Processes run as root of a user namespace of their own (the files
# they write are still yours). Ports that open inside are not forwarded out.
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

# -4: the host's servers listen on 127.0.0.1 (the gateway). Forwarded over IPv6 too, a
# connection to localhost's ::1 would be accepted inside and then reset, instead of refused.
# -t/-u none: nothing listening inside is forwarded out, so it never takes a port on the host.
# --no-pidns: the processes keep their PIDs; heavy-lock.sh watches and stops them by group.
pasta=(pasta --config-net --quiet --ipv4-only --no-pidns -t none -u none -T auto)

if [[ $(uname -s) != Linux ]] || ! command -v pasta >/dev/null; then
  echo "own-network.sh: no pasta (package passt) here: running without a network of its own." \
    "A Docker container starting or stopping can make Chrome drop requests (ERR_NETWORK_CHANGED)." >&2
  OWM_OWN_NETWORK=0 exec "$@"
fi
if ! err=$("${pasta[@]}" -- true 2>&1); then
  echo "own-network.sh: pasta can't make a network namespace here (${err:-no message}):" \
    "running without one. A Docker container starting or stopping can make Chrome drop" \
    "requests (ERR_NETWORK_CHANGED)." >&2
  OWM_OWN_NETWORK=0 exec "$@"
fi

export OWM_OWN_NETWORK=1
exec "${pasta[@]}" -- "$@"
