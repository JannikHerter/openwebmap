#!/bin/bash
# run.sh <cfg> <pot dir or -> <requests> <out> [reps] [threads-cpus]: in-process bench on the 7-country graph
W=$(cd "$(dirname "$0")" && pwd); p=""; [ "$2" != - ] && p=/w/$2
exec docker run --rm --cpus ${6:-1} --memory 9.5g -u $(id -u):$(id -g) -e OWM_POT=$p -e OWM_STATS=1 ${ENVS} -v $W:/w -v ${G:-$W/../../../valhalla}:/graph:ro valhalla-dev-local:24.04 /w/tools/bench /w/cfg/$1.json /w/$3 ${5:-2} >$W/$4 2>$W/$4.err
