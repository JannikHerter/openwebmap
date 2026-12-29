#!/usr/bin/env bash
# Trial. deep.sh truck | start <plain|count> <graphs…>: g3 = the new graph with a bounds file of their own for trucks; the servers on :8001 to :8003
set -euo pipefail
case $1 in
truck)
  cp -al g2 g3; for f in valhalla.json traffic.tar; do rm "g3/$f"; cp "g2/$f" "g3/$f"; done
  mkdir g3/building
  time docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/g3:/custom_files" --entrypoint valhalla_build_lower_bounds trial-plain \
    /custom_files/valhalla.json /custom_files/building "$(nproc)" truck
  mv g3/building/truck.bounds g3/lower-bounds/; rm -rf g3/building; ls -l g3/lower-bounds; df -h . | tail -1 ;;
start)
  image=trial-$2; shift 2
  for n in 1 2 3; do docker rm -f "v$n" >/dev/null 2>&1 || true; done
  for n in "$@"; do
    : >"g$n/count"
    docker run -d --name "v$n" --memory 4800m --memory-swap 4800m --user "$(id -u):$(id -g)" -p "127.0.0.1:800$n:8002" -v "$PWD/g$n:/custom_files" -e COUNT_FILE=/custom_files/count \
      -e use_tiles_ignore_pbf=True -e build_admins=True -e build_time_zones=True -e build_elevation=False -e traffic_name=traffic -e server_threads=6 -e VALHALLA_WARM_UP=1 "$image"
  done
  for n in "$@"; do
    scripts/dev/wait-http.sh "http://127.0.0.1:800$n/status" --timeout 300 || { docker logs "v$n" | tail -40; exit 1; }
    timeout 400 bash -c "until docker logs v$n 2>&1 | grep 'Warm-up:'; do sleep 2; done" || echo "::warning::v$n: no warm-up line"
  done ;;
esac
