#!/usr/bin/env bash
# The weekly security scan (.github/workflows/security-scan.yml, docs/development.md#security-scan).
# Needs only Docker, so it runs here too:
#
#   scripts/ci/security-scan/scan.sh workflows          the workflows and dependabot.yml, with zizmor
#   scripts/ci/security-scan/scan.sh scripts            our shell scripts, with ShellCheck
#   scripts/ci/security-scan/scan.sh images [<commit>]  the images CI pushed for that commit of main (none
#                                                       named: the newest that has them), with Trivy
#
# Fails when there is something to do. Env: GH_TOKEN (workflows; default: gh's), OWM_IMAGES (images:
# their prefix)
set -euo pipefail
cd "$(dirname "$0")/../../.."
IMAGES="${OWM_IMAGES:-ghcr.io/jannikherter/openwebmap}"

tool() { # a scanner's image, pulled
  local image
  image="$(sed -n "s/^FROM \(.*\) AS $1\$/\1/p" scripts/ci/security-scan/Dockerfile)"
  # (registries answer "too many requests" now and then)
  docker pull -q "$image" >/dev/null || { sleep 20; docker pull -q "$image" >/dev/null; }
  echo "$image"
}

workflows() {
  local image
  image="$(tool zizmor)"
  # it asks GitHub whether a pinned commit belongs to the action, and whether a hole in it is known
  export GH_TOKEN="${GH_TOKEN:-$(gh auth token)}"
  docker run --rm -v "$PWD:/repo:ro" -w /repo -e GH_TOKEN "$image" --min-severity medium .github
}

scripts() {
  local image files
  image="$(tool shellcheck)"
  mapfile -t files < <(git ls-files '*.sh')
  docker run --rm -v "$PWD:/repo:ro" -w /repo "$image" -x -P SCRIPTDIR -S warning "${files[@]}"
  echo "${#files[@]} shell scripts, nothing found"
}

# Fails only on a critical hole that a newer version of the package closes. The high ones are listed:
# mostly they wait for the next build of a base image (Debian, Alpine, Caddy), and a scan that is red
# every week is one that nobody reads.
images() {
  local image commit="${1:-}" out service name critical=0 n
  image="$(tool trivy)"
  if [[ -z $commit ]]; then
    for commit in $(git rev-list --first-parent -n 50 HEAD) none; do
      if docker manifest inspect "$IMAGES/gateway:$commit" >/dev/null 2>&1; then break; fi
    done
    [[ $commit != none ]] || { echo "none of the last 50 commits has images at $IMAGES" >&2; return 1; }
  fi
  out="$(mktemp -d)"
  {
    echo "### Images of $commit"
    echo
    echo "Known holes that a newer version closes. Left out: npm and pnpm, which are in the images but"
    echo "never run there."
    echo
    echo "| Image | Severity | Package | Installed | Fixed in | Hole |"
    echo "|---|---|---|---|---|---|"
  } >"$out/report.md"
  # MOTIS isn't ours, but its version is (infra/docker-compose.yml)
  for name in $(sed -n 's/^  "\([a-z]*\) infra.*/\1/p' scripts/ci/build-images.sh) motis; do
    service="$IMAGES/$name:$commit"
    [[ $name != motis ]] || service="$(sed -n 's/.*MOTIS_IMAGE:-\(.*\)}.*/\1/p' infra/docker-compose.yml)"
    echo "==> $service" >&2
    docker run --rm -v owm-trivy:/root/.cache/trivy "$image" image --quiet --image-src remote --scanners vuln \
      --severity HIGH,CRITICAL --ignore-unfixed --skip-dirs usr/local/lib/node_modules --format json \
      "$service" >"$out/$name.json"
    jq -r --arg image "$name" '[.Results[]? | .Vulnerabilities[]?] | sort_by(.Severity, .PkgName)[]
      | "| \($image) | \(.Severity) | \(.PkgName) | \(.InstalledVersion) | \(.FixedVersion) | \(.VulnerabilityID) |"' \
      "$out/$name.json" >>"$out/report.md"
    n="$(jq '[.Results[]? | .Vulnerabilities[]? | select(.Severity == "CRITICAL")] | length' "$out/$name.json")"
    critical=$((critical + n))
  done
  tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}" <"$out/report.md"
  rm -r "$out"
  ((critical == 0)) || { echo "$critical critical holes with a fix: docs/development.md#security-scan" >&2; return 1; }
}

case "${1:-}" in
  workflows | scripts | images) "$@" ;;
  *) sed -n '2,12s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
