#!/usr/bin/env bash
# Trial. graphs.sh <new release> <its run>: g1 = the graph that is live, g2 = the new one, both running (:8001, :8002) with the server's config
set -euo pipefail
sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup /usr/share/swift /opt/hostedtoolcache/CodeQL; df -B1 . | tail -1; lscpu | grep -E 'Model name|^CPU\(s\)'; free -m | head -2
echo "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin; docker pull -q "$IMAGE"; mkdir -p data
fetch() { # <name> <release> <run>
  .github/trial/part.sh "$2" "$3" routing "got$1"; mv "got$1/valhalla-next" data/valhalla; rm -r "got$1"
  # the routes here use the bounds for cars and for a city bike: room for the other graph
  rm data/valhalla/lower-bounds/bicycle-{electric,mountain,road}.bounds
  scripts/data/valhalla-limits.sh >/dev/null; jq -c '[.thor.lower_bounds,.mjolnir.owm_limit_speeds,.owm_limit_speeds]' data/valhalla/valhalla.json
  mv data/valhalla "g$1"; ls -l "g$1" "g$1/lower-bounds"; df -B1 . | tail -1
}
[[ -z $1 ]] || fetch 2 "$1" "$2" # first: from the run it needs its room twice
fetch 1 data-europe51-20261226 0
[[ -n $1 ]] || { cp -al g1 g2; for f in valhalla.json traffic.tar; do rm "g2/$f"; cp "g1/$f" "g2/$f"; done; } # dry run: the same graph twice
for n in 1 2; do
  docker run -d --name "v$n" --memory 7g --memory-swap 7g --user "$(id -u):$(id -g)" -p "127.0.0.1:800$n:8002" -v "$PWD/g$n:/custom_files" \
    -e use_tiles_ignore_pbf=True -e build_admins=True -e build_time_zones=True -e build_elevation=False -e traffic_name=traffic -e server_threads=6 -e VALHALLA_WARM_UP=1 "$IMAGE"
  scripts/dev/wait-http.sh "http://127.0.0.1:800$n/status" --timeout 300 || { docker logs "v$n" | tail -40; exit 1; }
done
for n in 1 2; do timeout 400 bash -c "until docker logs v$n 2>&1 | grep 'Warm-up:'; do sleep 2; done" || echo "::warning::v$n: no warm-up line"; done
