#!/usr/bin/env bash
# Which commit of main the shared Docker stack runs, per service, and how far that is behind
# origin/main (as of the last `git fetch` in any checkout) in what the services are built from.
#
#   scripts/dev/stack-version.sh          the versions and the notice below, also when MOTIS is
#                                          older than main's patches for it; exit 1 when the
#                                          stack is behind or of unknown version
#   scripts/dev/stack-version.sh --warn   only the notice, on stderr, when it is; exit 0
#
# wait-stack.sh and the web e2e tests run it with --warn: a warning, never a failure.
# The version comes from the images (scripts/dev/lib/stack.sh); scripts/dev/update-stack.sh
# brings the stack up to date.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source-path=SCRIPTDIR source=lib/stack.sh
source "$here/lib/stack.sh"

case ${1:-} in
  --warn)
    stack_notice "$here"
    exit 0
    ;;
  "") ;;
  *)
    echo "usage: stack-version.sh [--warn]" >&2
    exit 64
    ;;
esac

command -v docker >/dev/null || { echo "docker isn't on PATH" >&2; exit 2; }
rows=$(stack_running)
[[ -n $rows ]] || { echo "no container of the compose project '$STACK_PROJECT' runs"; exit 1; }
while IFS=$'\t' read -r svc rev; do
  if [[ -n $rev ]]; then
    echo "$svc: $(git -C "$here" log -1 --format='%h %cd %s' --date=format:'%Y-%m-%d %H:%M' "$rev" -- 2>/dev/null ||
      echo "$rev (not in this repository)")"
  else
    echo "$svc: unknown version (an image without the $STACK_LABEL label)"
  fi
done <<<"$rows"
notice=$(stack_notice "$here" 2>&1; stack_motis_notice "$here" 2>&1)
[[ -z $notice ]] && exit 0
echo "$notice"
exit 1
