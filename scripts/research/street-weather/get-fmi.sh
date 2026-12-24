#!/usr/bin/env bash
# The FMI sky view study's data (CC BY 4.0, b2share nha1n-paf80). Skips what is complete.
cd "$(dirname "$0")"; U=https://fmi.b2share.csc.fi/api/records/nha1n-paf80/files
curl -s $U | jq -r '.entries[]|[.key,.size]|@tsv' | while read -r f s; do
  [[ $(stat -c %s "$f" 2>/dev/null) == "$s" ]] || echo "$f"
done | xargs -P 3 -I{} curl -sL --retry 3 -o {} $U/{}/content
echo done; ls | wc -l; du -sh .
