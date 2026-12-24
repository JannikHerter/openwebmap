#!/usr/bin/env bash
# the timetable with France, realtime copies and a checkout per service, side by side
set -euo pipefail
mkdir -p w out; source <(grep -v '^#' trial/run.txt)
(sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL /usr/share/swift) &
sudo swapoff -a
jobs=()
docker load -qi motis.tar & jobs+=($!)
(for i in 1 2 3; do gh release download trial-transit-countries -p with-fr.tar.zst -O - | tar -C w --zstd -x && break; [[ $i != 3 ]]; done) & jobs+=($!)
(for i in 1 2 3; do gh release download trial-transit-countries -p rt-fr.tar -O - | tar -C w -x && break; [[ $i != 3 ]]; done) & jobs+=($!)
npm i -g pnpm@12 >/dev/null 2>&1; pnpm install --frozen-lockfile >/dev/null
read -r -a svcs <<<"$SVCS"; list=()
for s in "${svcs[@]}"; do git worktree add -q "../lw-${s%%=*}" "${s#*=}"; done
for s in "${svcs[@]}"; do (cd "../lw-${s%%=*}" && pnpm install --frozen-lockfile >/dev/null) & jobs+=($!); list+=("${s%%=*}=$(realpath "../lw-${s%%=*}")"); done
for j in "${jobs[@]}"; do wait "$j"; done
rm motis.tar; [[ ! -f kept.tar ]] || { tar -xf kept.tar; rm kept.tar; }
# "before": without longer walks
if [[ -d ../lw-before ]]; then sed -i 's/const quick = params.get("numItineraries") === "1";/const quick = true;/' ../lw-before/apps/transit/src/plan.ts; grep -c 'const quick = true' ../lw-before/apps/transit/src/plan.ts; fi
# the same timetable twice: without and with realtime (the big files are links)
mkdir w/rt-server; mv w/rt w/rt-server/feeds; cp -al w/new w/rt; rm w/rt/config.yml w/rt/config-rt.yml; cp w/new/config-rt.yml w/rt/
python3 -I trial/withrt.py w/rt trial/odbl-rt.json || python3 -I trial/withrt.py w/rt
sed -n '/^limits/,$p' w/new/config.yml >out/config.txt; lscpu | grep Model | tee out/summary.txt; df -h / | tail -1
docker network create n >/dev/null
docker run -d --name transit --network n -v "$PWD/trial:/t:ro" -v "$PWD/w/rt-server:/w:ro" python:3-alpine python3 -I /t/rt.py serve /w/feeds 8096 >/dev/null
echo +io | sudo tee /sys/fs/cgroup/cgroup.subtree_control /sys/fs/cgroup/system.slice/cgroup.subtree_control >/dev/null
echo "SVCS=${list[*]}" >>"$GITHUB_ENV"; echo "GB=$GB" >>"$GITHUB_ENV"
