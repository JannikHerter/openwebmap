#!/usr/bin/env bash
# Trial. part.sh <release> <run> <part> <target>: that part of the published release, or of its run before it is published
set -euo pipefail
rel=$1 run=$2 part=$3 to=$4 g=$4.json
if gh release download "$rel" -p generation.json -O "$g" --clobber 2>/dev/null && [[ $(gh release view "$rel" --json isDraft --jq .isDraft) == false ]]; then
  python3 -I - "$g" "https://github.com/$GH_REPO/releases/download/$rel" <<'P'
import json, sys
g = json.load(open(sys.argv[1])); g["url"] = sys.argv[2]; json.dump(g, open(sys.argv[1], "w"))
P
  echo "$part: from the release $rel"
else
  id="$(gh api "repos/$GH_REPO/actions/runs/$run/artifacts?name=part-$part" --jq '[.artifacts[]|select(.expired|not)]|last|.id // empty')"
  [[ -n $id ]] || { echo "::error::no $rel and no part-$part in $run"; exit 1; }
  gh api "repos/$GH_REPO/actions/artifacts/$id/zip" >"$to.zip"; python3 -I -m zipfile -e "$to.zip" "$to.dl"; rm "$to.zip"
  python3 -I scripts/data/region-release.py seal "$to.dl" "$g" "$part" generation=data-trial url="file://$PWD/$to.dl"
  echo "$part: from the run $run"
fi
python3 -I scripts/data/region-release.py size "$g" "$part"
python3 -I scripts/data/region-release.py fetch "$g" "$part" "$to"; rm -rf "$to.dl"
