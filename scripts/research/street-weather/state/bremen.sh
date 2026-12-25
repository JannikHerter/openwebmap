#!/usr/bin/env bash
# Bremen's and Bremerhaven's skies on this machine, 2 cores, low priority; can be started again at any time. Result: ni/again/*.npz
set -euo pipefail
cd "$(dirname "$0")"; PY=../venv/bin/python; export OPENBLAS_NUM_THREADS=1
room() { until [ "$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)" -ge 4500 ]; do sleep 30; done; }
[ -d blocks ] || { rm -rf packed; gh run download 51624652893 -R JannikHerter/openwebmap --name street-blocks --dir packed; mkdir -p unpack; tar --zstd -xf packed/blocks.tar.zst -C unpack; mv unpack/blocks blocks; rm -r unpack packed; }
room; [ -f bremen-index.json ] || { nice -n 15 taskset -c 0,1 $PY ../state/bremen.py ni.json bremen bremen-index.json.part; mv bremen-index.json.part bremen-index.json; }
# only the blocks that see Bremen's heights
mkdir -p some again; while read -r b; do [ -f "blocks/$b.pkl" ] && ln -sf "../blocks/$b.pkl" some/ || true; done < bremen/blocks.txt; echo "$(ls some | wc -l) blocks with streets"
room; nice -n 15 taskset -c 0,1 $PY ../state/sky.py bremen-index.json some again 0/1
echo finished
