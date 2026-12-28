#!/usr/bin/env bash
# The container's start: upstream's own, with warm-up.py beside it. When that is done, its entry
# stays in the process list as defunct: Valhalla, the first process, doesn't collect it.
if [[ ${1:-} == build_tiles && ${VALHALLA_WARM_UP:-1} != 0 ]]; then
  nice -n 10 python3 -I /usr/local/bin/warm-up.py &
fi
exec /valhalla/scripts/docker-entrypoint.sh "$@"
