#!/usr/bin/env bash
# rehearse.sh small|full: the switch to #1040 on a real stack with the server's compose files.
# data/transit/live runs the old format, the new one waits in OLDSET/NEWSET copies (full) or is uploaded (small).
set -uo pipefail
T=data/transit OUT=out/$1; mkdir -p "$OUT"
OLD=localhost/openwebmap-motis:before-1040 NEW=localhost/openwebmap-motis:pr1040 USUAL=localhost/openwebmap-motis:2.11.4-mmap
export COMPOSE="docker compose -f infra/docker-compose.yml -f infra/compose.16gb.yml -f infra/compose.images.yml -f infra/compose.tls.yml"
export HEALTH_FROM=49.5999,6.1342 HEALTH_TO=49.4940,5.9860
bad=0 P=$PWD/$OUT/probes.txt
now() { date +%s.%N; }
fmt() { head -c 8 "$1/tt.bin" 2>/dev/null | od -An -tx1 | tr -d ' \n'; }
F_OLD=5fe462190044c28a F_NEW=797a176b5a9dd354
plan() { curl -fsS --max-time 15 "http://127.0.0.1:8080/api/transit/v6/plan?fromPlace=$HEALTH_FROM&toPlace=$HEALTH_TO&time=2026-12-28T08:00:00Z" 2>/dev/null | grep -q '"itineraries":\[{'; }
# expect old|new: what runs, on which data, and that a plan is answered
expect() {
  local want=$1 id img f have=wrong
  id=$($COMPOSE ps -q motis); img=$(docker inspect -f '{{.Image}}' "$id" 2>/dev/null); f=$(fmt $T/live)
  [[ $img == "$(docker image inspect -f '{{.Id}}' $OLD)" && $f == "$F_OLD" ]] && have=old
  [[ $img == "$(docker image inspect -f '{{.Id}}' $NEW)" && $f == "$F_NEW" ]] && have=new
  local p=no; plan && p=yes
  local mem; mem=$(docker inspect -f '{{.HostConfig.Memory}}' "$id" 2>/dev/null)
  echo "   now: $have image and data together, plan answered: $p, memory limit $mem, containers: $(docker ps -a --format '{{.Names}}={{.State}}' | grep motis | paste -sd ' '), folders: $(ls $T | paste -sd ' ')"
  [[ $have == "$want" && $p == yes && $mem == 2684354560 ]] || { echo "   !!! WRONG, expected $want"; bad=1; docker logs --tail 5 "$id" 2>&1 | cut -c1-200; }
}
begin() { echo; echo "=== $*"; t0=$(now); }
end() { sleep 3; kill -0 $prober || { echo '   !!! the prober is gone'; bad=1; }; python3 -I trial/outage.py "$P" "$t0" "$(now)"; }
code() { echo "   exit $1 (expected $2)"; [[ $1 == "$2" ]] || { echo "   !!! WRONG"; bad=1; tail -20 "${3:-/dev/null}"; }; }
# the documented command, in the background as on the server (nohup: a lost connection doesn't end it)
switch() { # <image> <staged> <log> [env …]
  local i=$1 s=$2 l=$3; shift 3
  nohup env "$@" TRANSIT_IMAGE="$i" STAGED="$s" scripts/data/swap-staged.sh "$PWD" transit >"$OUT/$l.log" 2>&1 &
  pid=$!
}
there() { switch $NEW .upload "$1"; wait $pid; code $? 0 "$OUT/$1.log"; }
back() { switch $OLD .before "$1"; wait $pid; code $? 0 "$OUT/$1.log"; mv -T $T/live.before $T/live.upload; }
# cut <event> <which>: waits for that event of a MOTIS container, then kills at once
arm() { rm -f "$OUT/fifo"; mkfifo "$OUT/fifo"; docker events --filter label=com.docker.compose.service=motis --filter event="$1" --format '{{.Action}}' >"$OUT/fifo" 2>/dev/null & ev=$!; exec 9<"$OUT/fifo"; sleep 1.5; }
cut_at() { # compose|script|both
  local what
  read -r -t 60 what <&9 || { echo "   !!! no event"; bad=1; }
  [[ $1 == script ]] || pkill -9 -x docker-compose || { echo "   !!! docker compose wasn't running any more"; bad=1; }
  [[ $1 == compose ]] || kill -9 $pid
  kc=$(now); echo "   killed $1 at \"$what\"; then: $(docker ps -a --format '{{.Names}}={{.State}}' | grep motis | paste -sd ' '); $(ls $T | grep live | paste -sd ' ')"
  exec 9<&-; kill -9 $ev 2>/dev/null; wait $ev 2>/dev/null
}

python3 -I trial/probe.py "$P" & prober=$!
( while sleep 1; do du -sB1 $T 2>/dev/null | cut -f1; done >"$OUT/du.txt" ) & sampler=$!
start_du=$(du -sB1 $T | cut -f1)
docker events --filter container=openwebmap-motis-1 --format '{{.Time}} {{.Action}}' >"$OUT/all-events.txt" 2>/dev/null & allev=$!
sleep 5; echo "=== before"; expect old

if [[ $1 == small ]]; then
  begin "2. an upload made with #1040's image (upload-transit.sh, then refresh-transit.sh as the service runs it)"
  UPLOAD_SSH=$PWD/trial/fake-ssh.sh scripts/data/upload-transit.sh here /dev/null /dev/null | sed 's/^/   /'
  TRANSIT_REFRESH=upload scripts/data/refresh-transit.sh >"$OUT/refused.log" 2>&1; code $? 1; tail -3 "$OUT/refused.log" | sed 's/^/   /'
  end; expect old; [[ $(fmt $T/live.upload) == "$F_NEW" ]] || { echo "   !!! not kept in live.upload"; bad=1; }
  echo "   containers since: $(docker inspect -f '{{.State.StartedAt}}' openwebmap-motis-1)"
fi
begin "3. the switch"; there switch; end; expect new
begin "4. the way back"; back back; end; expect old
begin "4. forward again"; there forward; end; expect new
if [[ $1 == full ]]; then
  begin "way back with nothing in the page cache"; sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null; back back-cold; end; expect old
  begin "forward with nothing in the page cache"; sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null; there cold; end; expect new
fi
back reset >/dev/null; expect old
if [[ $1 == small ]]; then
  begin "5a. the shell is killed while docker compose works, then the same command again"
  arm die; switch $NEW .upload cut-a; cut_at script; wait $pid 2>/dev/null; while pgrep -x docker-compose >/dev/null; do sleep 0.1; done; sleep 2
  there cut-a-again; end; expect new; back r1 >/dev/null
  for at in create die destroy rename; do
    begin "5b. docker compose is killed at $at, the script goes on"
    arm $at; switch $NEW .upload cut-b-$at; cut_at compose; wait $pid; code $? 1 "$OUT/cut-b-$at.log"; end; expect old
    [[ ! -d $T/live.failed ]] || mv -T $T/live.failed $T/live.upload
    echo "   and the same command again:"; there cut-b-$at-again; expect new; back r2 >/dev/null
    begin "5c. both are killed at $at (as in a power cut), 5 s later the same command again"
    arm $at; switch $NEW .upload cut-c-$at; cut_at both; wait $pid 2>/dev/null; sleep 5
    there cut-c-$at-again; end; expect new; back r3 >/dev/null
    begin "5d. both are killed at $at, 5 s later the next daily run's repair"
    arm $at; switch $NEW .upload cut-d-$at; cut_at both; wait $pid 2>/dev/null; sleep 5
    scripts/data/swap-staged.sh "$PWD" transit-repair >"$OUT/repair-$at.log" 2>&1; code $? 0 "$OUT/repair-$at.log"; end; expect old
  done
fi
begin "6. a switch whose check fails (the wrong image for the data, it restarts again and again; HEALTH_TIMEOUT=60)"
switch $OLD .upload failing HEALTH_TIMEOUT=60; wait $pid; code $? 1 "$OUT/failing.log"; end; expect old
[[ ! -d $T/live.failed ]] || mv -T $T/live.failed $T/live.upload
if [[ $1 == small ]]; then
  begin "6. a switch to an image that can't start"
  docker tag "$(docker inspect -f '{{.Image}}' openwebmap-gateway-1)" localhost/openwebmap-motis:broken
  switch localhost/openwebmap-motis:broken .upload broken; wait $pid; code $? 1 "$OUT/broken.log"; end; expect old
  [[ ! -d $T/live.failed ]] || mv -T $T/live.failed $T/live.upload
  begin "7. switched for good: the usual name, an ordinary deploy (up -d), then the next daily upload"
  python3 -I trial/readme.py there >"$OUT/there.sh"; python3 -I trial/readme.py back >"$OUT/back.sh"; cat "$OUT/there.sh" | sed 's/^/   | /'
  docker tag $NEW localhost/openwebmap-motis:times; docker tag $OLD localhost/openwebmap-motis:before-times
  bash "$OUT/there.sh"; grep -q '^switched$' $T/switch.log || { echo "   !!! not switched"; bad=1; cat $T/switch.log; }; expect new
  bash "$OUT/back.sh"; grep -q '^back$' $T/switch.log || { echo "   !!! not back"; bad=1; cat $T/switch.log; }; expect old; mv -T $T/live.before $T/live.upload
  bash "$OUT/there.sh"; $COMPOSE up -d --no-deps motis transit gateway valhalla 2>&1 | tail -4; until plan; do sleep 1; done; end; expect new
  date -Is >$T/build/data/.import-done
  begin "   the next daily upload"; UPLOAD_SSH=$PWD/trial/fake-ssh.sh scripts/data/upload-transit.sh here /dev/null /dev/null >/dev/null
  TRANSIT_REFRESH=upload scripts/data/refresh-transit.sh >"$OUT/daily.log" 2>&1; code $? 0 "$OUT/daily.log"; end; expect new
fi
kill $sampler $allev $prober 2>/dev/null
echo; echo "disk: data/transit had $((start_du / 1000000)) MB at the start, at most $(($(sort -n "$OUT/du.txt" | tail -1) / 1000000)) MB; live $(du -sm $T/live | cut -f1) MiB"
exit $bad
