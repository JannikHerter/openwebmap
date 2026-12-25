#!/usr/bin/env bash
# Makes a dated release for people who run their own server (docs/server-updates.md#releases): the tag
# server-<date> on the newest commit of main that CI has pushed images of, with the steps since the
# release before as its notes. Run it on your own computer, from any checkout. Needs docker (it asks
# the registry for the images) and, to publish, gh.
#
#   scripts/release-server.sh             only shows it
#   scripts/release-server.sh --publish   makes the tag and the release on GitHub
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source-path=SCRIPTDIR source=dev/lib/stack.sh
source "$here/dev/lib/stack.sh"
# shellcheck source-path=SCRIPTDIR source=dev/lib/switch.sh
source "$here/dev/lib/switch.sh"
say() { echo "release-server: $*"; }
fail() {
  say "$1" >&2
  exit 1
}
[[ $# == 0 || ($# == 1 && $1 == --publish) ]] || fail "usage: release-server.sh [--publish]"

git_() { git -C "$here" "$@"; }
repo=$(git_ remote get-url origin | sed -E 's#^(git@|https://)github\.com[:/]##; s#\.git$##')
images=${OWM_IMAGES:-ghcr.io/${repo,,}}
git_ fetch -q origin main:refs/remotes/origin/main 'refs/tags/server-*:refs/tags/server-*' || fail "git fetch failed"
last=$(git_ tag -l 'server-*' --sort=-version:refname | sed -n 1p)
# (the first one: the steps of the last month)
from=${last:-$(git_ rev-list -1 --first-parent --before='30 days ago' origin/main)}
from=${from:-$(git_ rev-list --max-parents=0 origin/main | tail -n 1)}
commit=$(newest_images "$here" "$images" "$from" origin/main)
[[ -n $commit ]] || fail "no commit of main since ${last:-then} has images from CI"
tag=server-$(date +%F)
[[ -z $(git_ tag -l "$tag") ]] || fail "$tag is there already"

steps=$(new_steps "$here" "$from" "$commit")
# (the page's links work from docs/ only)
steps=$(sed -E "s#\]\(([a-z][A-Za-z0-9/_-]*\.md)#](https://github.com/$repo/blob/$commit/docs/\1#g" <<<"$steps")
notes="For servers that run OpenWebMap themselves. Only the newest release is supported.

## You must do

${steps:-Nothing.}

## Update

On the server, in the checkout: \`git pull && scripts/deploy.sh release\`. It checks first, changes nothing if something is missing, and goes back by itself when the new version doesn't answer ([how](https://github.com/$repo/blob/$commit/docs/hosting.md#deploying)). From several releases back, it shows the steps of those too.
${last:+
[All changes since $last](https://github.com/$repo/compare/$last...$tag)
}"
say "$tag → $(git_ log -1 --format='%h of %cd, %s' --date=format:'%Y-%m-%d %H:%M' "$commit")"
echo
echo "$notes"
if [[ ${1:-} != --publish ]]; then
  say "nothing published. To make it: scripts/release-server.sh --publish"
  exit 0
fi
# (not "latest": the page's other releases are the app's)
gh release create "$tag" --repo "$repo" --target "$commit" --title "Server $(date +%F)" --latest=false --notes "$notes"
