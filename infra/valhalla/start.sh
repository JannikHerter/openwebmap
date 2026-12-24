#!/usr/bin/env bash
# The container's start: upstream's own, with warm-up.py beside it when this container serves a
# graph (build-routing.sh uses the image too, with serve_tiles=False). When it is done, its entry
# stays in the process list as defunct: Valhalla, the first process, doesn't collect it.
if [[ ${1:-} == build_tiles && ${serve_tiles:-} == True && ${VALHALLA_WARM_UP:-1} != 0 ]]; then
  nice -n 10 python3 -I /usr/local/bin/warm-up.py &
fi
exec /valhalla/scripts/docker-entrypoint.sh "$@"
