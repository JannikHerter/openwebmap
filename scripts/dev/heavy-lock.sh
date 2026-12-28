#!/usr/bin/env bash
# Runs a heavy job (the web e2e suite, a Gradle build, on-device UI tests, a Rust build in
# Docker) once one of a few machine-wide slots is free, so agent threads in different
# worktrees don't all load the machine at once (docs/development.md#shared-machine).
#
#   scripts/dev/heavy-lock.sh [--profile NAME] [--slots N] [--timeout S] [--max-hold MIN]
#                             [--idle MIN] -- <command> [args …]
#
# By default run one unrestricted job at a time on Linux with up to 16 GiB of RAM, two otherwise
# (OWM_HEAVY_SLOTS). The one-job default reserves both locks for older checkouts. Beside it a
# capped focused e2e run may take a side slot. Research builds and long benchmarks
# (--profile research) don't start on such hosts and elsewhere run one at a time.
# The locks in $XDG_RUNTIME_DIR/openwebmap-heavy are shared by every checkout of the user.
# Each flock is free again when the job ends or is killed. The folder is emptied on reboot.
# Jobs queue with an entry per lock they need (see below). A job never takes a slot an
# earlier waiter could have. With flock alone a free slot went to whichever waiter polled
# first, and a job could wait while later ones started. While waiting it prints which jobs hold the slots and how many wait
# ahead, once a minute. A job started inside a job (OWM_HEAVY_LOCKED=1, or inside a plain
# `flock` of a slot file) runs at once.
# The command doesn't inherit the lock's file descriptor: a daemon it starts (Gradle, adb,
# Vite) doesn't keep the slot after the job. The command runs in its own process group with
# stdin from /dev/null. SIGINT (Ctrl-C) and SIGTERM are passed on to that whole group. If
# SIGTERM kills the command directly, it goes to the rest of the group too. In either case
# the slot is held until the group has ended (at most 30 s more, OWM_HEAVY_GRACE).
# After forking the job this script starts a guard in a separate process group. If a harness
# kills the wrapper's group, the guard sends TERM to the job group and holds the slot as above.
# SIGKILL of both holders (or just this script between the two forks) frees the slot at once.
# Ctrl-Z is ignored. Started with `&` from a script, a command ignores SIGINT with or without
# this wrapper. Stop it with SIGTERM.
# A waiter that leaves without a slot (--timeout, or killed while it waits, as a coding agent's
# harness does with a background command at its time limit) keeps its place in the queue for
# 15 min (OWM_HEAVY_KEEP, seconds): a job started again from the same checkout in that time
# queues where the first one stood, not at the back (kept/, see below).
# A watchdog frees the slot of a job that no longer needs it, see "The watchdog" below:
# SIGTERM to the job's group (SIGKILL after the grace time) once the job has held the slot
# longer than --max-hold (OWM_HEAVY_MAX_HOLD; default 30 min focused, 60 web, 90 others), or
# after --idle minutes without CPU or I/O (OWM_HEAVY_IDLE; default 20 for web tests, else 0 =
# never).
# Exit status: the command's; 75 no slot was free within --timeout (default 3600 s,
# OWM_HEAVY_TIMEOUT); 69 a research job on a host with 16 GiB of RAM or less; 64 wrong usage.
set -uo pipefail

usage() {
  echo "$*" >&2
  echo "usage: heavy-lock.sh [--profile NAME] [--slots N] [--timeout S] [--max-hold MIN]" \
    "[--idle MIN] -- <command> [args …]" >&2
  exit 64
}

original=("$@")
profile=auto
slots="${OWM_HEAVY_SLOTS:-}" timeout="${OWM_HEAVY_TIMEOUT:-3600}"
max_hold="${OWM_HEAVY_MAX_HOLD:-}" idle="${OWM_HEAVY_IDLE:-}"
while (($#)); do
  case $1 in
    --profile) profile=${2:-} && shift ;;
    --slots) slots=${2:-0} && shift ;;
    --timeout) timeout=${2:-} && shift ;;
    --max-hold) max_hold=${2:-} && shift ;;
    --idle) idle=${2:-} && shift ;;
    --) shift && break ;;
    *) usage "unknown option $1 (the command goes after --)" ;;
  esac
  shift
done
(($#)) || usage "no command"

[[ $timeout =~ ^[0-9]+$ ]] || usage "--timeout needs whole seconds, got '$timeout'"
[[ -z $max_hold || $max_hold =~ ^[1-9][0-9]*$ ]] ||
  usage "--max-hold needs whole minutes > 0, got '$max_hold'"
[[ -z $idle || $idle =~ ^(0|[1-9][0-9]*)$ ]] ||
  usage "--idle needs whole minutes (0: never), got '$idle'"

# Up to 16 GiB is a small host. On a 15.3 GiB laptop an Android job peaked at 4-8 GB, and a
# country build beside a benchmark and an Android job used up RAM and zram. A research job
# there would also hold the queue for hours: refuse it, even inside another job's slot.
ram_kib=$(awk '/^MemTotal:/ {print $2; exit}' "${OWM_HEAVY_MEMINFO:-/proc/meminfo}" 2>/dev/null)
small=0
[[ $ram_kib =~ ^[1-9][0-9]*$ ]] && ((ram_kib <= 16 * 1024 * 1024)) && small=1
if [[ $profile == research ]] && ((small)) && [[ ${OWM_HEAVY_RESEARCH:-} != 1 ]]; then
  echo "heavy-lock: not started: research builds and long benchmarks need more than 16 GiB" \
    "of RAM ($((ram_kib / 1024)) MiB here). Use the dev-routing workflow, a build host" \
    "(scripts/data/remote-build.sh) or a larger machine (docs/development.md#shared-machine)." >&2
  echo "heavy-lock: OWM_HEAVY_RESEARCH=1 runs it anyway, when nobody else uses this machine" >&2
  exit 69
fi

[[ ${OWM_HEAVY_LOCKED:-} == 1 ]] && exec "$@"

dir="${OWM_HEAVY_DIR:-${XDG_RUNTIME_DIR:-/tmp/owm-$UID}/openwebmap-heavy}"
mkdir -p "$dir" || usage "cannot create $dir"

# A job started inside a plain `flock` of a slot (an old brief's ~/.cache/openwebmap/heavy.lock
# is a link to slot 1 here) holds that slot through a file descriptor it inherited, without
# OWM_HEAVY_LOCKED: run it at once too, or the one job would take a second slot. The slot is
# ours when another open of its file can't lock it but the inherited one can.
real_dir=$(cd "$dir" && pwd -P)
for f in /proc/$$/fd/[0-9]*; do
  lock=$(readlink "$f" 2>/dev/null) || continue
  [[ $lock == "$real_dir"/slot-*.lock ]] || continue
  if ! flock -n "$lock" true 2>/dev/null && flock -n "${f##*/}" 2>/dev/null; then
    export OWM_HEAVY_LOCKED=1
    exec "$@"
  fi
done

# Only known, bounded commands may share a small host. Never infer the contents
# of a shell batch. A nested call inherits its outer job's limits and ticket.
if [[ $profile == auto ]]; then
  profile="batch"
  # (own-network.sh changes only the network the command sees: `test:e2e`)
  inner=("$@")
  [[ ${inner[0]##*/} == own-network.sh ]] && inner=("${inner[@]:1}")
  if [[ ${inner[0]:-} == playwright && ${inner[1]:-} == test ]]; then
    profile=web
    [[ ${OWM_E2E_WORKERS:-} == 1 ]] && profile=focused
  fi
fi
# Fixed reservations: two 4 GiB / 4 CPU slots leave at least 4 GiB on a
# 12 GiB host. Smaller jobs get a tighter ceiling. Limit the priority boost
# to one minute per class, so even a stream of short tests can't starve a build.
offset=0 limit=0
case $profile in
  focused) limit=3072 cpu=300 offset=-60 ;;
  web) limit=4096 cpu=400 ;;
  background) limit=4096 cpu=300 offset=60 ;;
  research) offset=60 ;;
  android|batch) ;;
  *) usage "unknown profile: $profile" ;;
esac
# How long a job may hold its slot. Long enough for the slowest normal run of its kind
# (a whole e2e suite takes ~8 min under load, a Gradle build or an emulator test 10–30 min).
# A longer job asks for more with --max-hold, which waiters see in the queue listing.
if [[ -z $max_hold ]]; then
  case $profile in
    focused) max_hold=30 ;;
    web) max_hold=60 ;;
    *) max_hold=90 ;;
  esac
fi
# The idle check sees only the job's own processes. A Gradle daemon reused from an earlier
# build or a Docker container does a batch's work outside them: only web tests by default.
if [[ -z $idle ]]; then
  case $profile in
    focused|web) idle=20 ;;
    *) idle=0 ;;
  esac
fi

# A scope keeps the wrapper, guard and descendants together. Re-exec before
# taking any locks. Preserve argv verbatim (including dollar signs in bash -c).
# Check the actual cgroup before allowing overlap, even on a partial delegation.
cg=""
if [[ -r /proc/self/cgroup ]]; then
  path=$(cut -d : -f3 /proc/self/cgroup)
  if [[ $path == */owm-heavy-$$.scope ]]; then
    cg="/sys/fs/cgroup$path"
  # A runner can have a user bus while the agent runs in a system service.
  # Only processes inside this user's manager can inherit their user slice.
  elif [[ $path == */user@"$UID".service/* && -S ${XDG_RUNTIME_DIR:-}/systemd/private ]] &&
       systemd-run --help 2>/dev/null | grep -- --expand-environment >/dev/null; then
    props=()
    if ((limit)); then
      props=(-p "MemoryMax=${limit}M" -p MemorySwapMax=0 -p "CPUQuota=$cpu%")
    fi
    # Keep T3's aggregate limit and keep argv out of the journal's unit description.
    exec systemd-run --user --scope --slice-inherit -q --expand-environment=no \
      --unit="owm-heavy-$$.scope" --description="OpenWebMap heavy job ($profile)" \
      "${props[@]}" -- bash "$0" "${original[@]}"
  fi
fi
# big.lock is held exclusively by the unrestricted job of a small host and by a research job.
# A focused run takes the side slot only while it is held. Others pass a research job that
# waits for it.
paired=0 big=0 side=0 count_side=0
if [[ -z $slots ]]; then
  slots=2
  if ((small)); then
    slots=1 paired=1 big=1
    if ((limit && ram_kib >= 12 * 1024 * 1024)) && [[ -n $cg && -r $cg/memory.max && -r $cg/cpu.max ]] &&
        [[ $(<"$cg/memory.max") == "$((limit * 1024 * 1024))" && $(<"$cg/cpu.max") != max* ]]; then
      # A capped job in the side slot counts as one of the two jobs.
      slots=2 paired=0 big=0 count_side=1
      # Measured peaks of focused runs stayed below 1 GB, inside the 3 GiB cap.
      [[ $profile == focused ]] && side=1
    fi
  fi
fi
[[ $profile == research ]] && big=1
[[ $slots =~ ^[0-9]+$ && $slots -gt 0 ]] || usage "--slots needs a number > 0, got '$slots'"

# The queue: each waiter has a ticket, queue/<arrival in ns>-<pid>, that it holds a flock on
# while it waits. A waiter takes a slot only when fewer tickets are ahead of it than slots are
# free. A ticket whose waiter is gone (killed outright) is removed by whoever sees it first:
# its pid has ended, or nobody holds its lock. (The lock is taken before the ticket gets its
# name, so a new ticket never looks abandoned.)
queue="$dir/queue"
mkdir -p "$queue" || usage "cannot create $queue"

# A kept place: kept/<checkout>@<pid> holds a waiter's arrival (in ns) from when it queues until
# it gets a slot, touched while it waits. Its waiter gone without a slot (pid ended), a new job
# from the same checkout (git top level, or the directory) takes the oldest such file younger
# than OWM_HEAVY_KEEP and queues with its arrival. Written before waiting, so a waiter killed
# outright (SIGKILL) keeps its place too. A file whose waiter lives is someone else's place.
kept="$dir/kept" keep_for="${OWM_HEAVY_KEEP:-900}"
[[ $keep_for =~ ^[0-9]+$ ]] || usage "OWM_HEAVY_KEEP needs whole seconds, got '$keep_for'"
mkdir -p "$kept" || usage "cannot create $kept"
checkout=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
checkout=${checkout//\//%}
arrival=$(date +%s%N) mine="$kept/$checkout@$$" oldest="" oldest_arrival=$arrival
for f in "$kept/$checkout"@*; do
  [[ -e $f ]] || continue
  kill -0 "${f##*@}" 2>/dev/null && continue
  if (($(date +%s) - $(stat -c %Y "$f" 2>/dev/null || echo 0) >= keep_for)); then
    rm -f "$f"
    continue
  fi
  read -r old <"$f" 2>/dev/null || continue
  [[ $old =~ ^[0-9]{19}$ ]] && ((old < oldest_arrival)) && oldest=$f oldest_arrival=$old
done
# Two new jobs of one checkout may pick the same file: the one whose mv works has its place.
if [[ -n $oldest ]] && mv "$oldest" "$mine" 2>/dev/null; then
  arrival=$oldest_arrival
  echo "heavy-lock: back in the queue at the place taken at" \
    "$(date -d "@${arrival:0:10}" +%H:%M:%S)" >&2
fi
echo "$arrival" >"$mine" || usage "cannot write $mine"

# Keep the real arrival for retries. Older checkouts also sort by this key.
ticket="$queue/$((arrival + offset * 1000000000))-$$" tfd=""
# The ticket's content is the profile (older checkouts leave it empty).
exec {tfd}>"$queue/.new-$$" && flock -n "$tfd" && echo "$profile" >&"$tfd" &&
  mv -f "$queue/.new-$$" "$ticket" || usage "cannot queue in $queue"
# leaving without a slot: the kept place counts from now
leave_queue() {
  rm -f "$ticket" "$ticket-pair-$$"
  touch "$mine" 2>/dev/null
}
trap leave_queue EXIT
# Older two-slot checkouts count ticket names. Reserve both places with one locked
# inode and one retry record. Both names end in our pid for stale-ticket cleanup.
if ((paired)); then ln "$ticket" "$ticket-pair-$$" || usage "cannot queue in $queue"; fi

one_running() { ! flock -n "$dir/big.lock" true 2>/dev/null; }

# Count live tickets for admission, jobs for the progress message, side for the focused runs
# that wait for the side slot too.
ahead() {
  local t n=0 checked="" kind busy=""
  for t in "$queue"/[0-9]*; do
    [[ -e $t && $t < $ticket ]] || continue
    [[ ${1:-} == jobs && $t == "$queue"/*-pair-* ]] && continue
    if ! kill -0 "${t##*-}" 2>/dev/null; then
      rm -f "$t"
      continue
    fi
    # the first one ahead also by its lock (a pid can be reused): the head is the one that
    # would hold up everyone
    if [[ -z $checked ]] && flock -n "$t" true 2>/dev/null; then
      rm -f "$t"
      continue
    fi
    checked=1 kind=""
    read -r kind <"$t" 2>/dev/null
    if [[ ${1:-} == side ]]; then
      [[ $kind == focused ]] || continue
    elif ((!big)) && [[ $kind == research ]]; then
      # It waits for the research job that runs: don't wait behind it for hours. (A job
      # that takes big.lock itself can't run beside that job anyway.)
      [[ -n $busy ]] || { one_running && busy=1 || busy=0; }
      ((busy)) && continue
    fi
    n=$((n + 1))
  done
  echo "$n"
}

# Free slots. Where a capped job in the side slot counts, it takes one of them
# (not for `units`, the free locks alone).
free_slots() {
  local i n=0
  for ((i = 1; i <= slots; i++)); do
    flock -n "$dir/slot-$i.lock" true 2>/dev/null && n=$((n + 1))
  done
  if [[ ${1:-} != units ]] && ((count_side && n)) &&
      ! flock -n "$dir/slot-side.lock" true 2>/dev/null; then
    n=$((n - 1))
  fi
  echo "$n"
}

fd="" slot=""
if ((paired)); then
  exec {second}>>"$dir/slot-2.lock" || usage "cannot open $dir/slot-2.lock"
fi
if ((big)); then
  exec {bigfd}>>"$dir/big.lock" || usage "cannot open $dir/big.lock"
fi
take_slot() {
  local i waiting
  # Don't hold a slot lock for nothing while another research job runs.
  if ((big && !paired)) && one_running; then return 1; fi
  for ((i = 1; i <= slots; i++)); do
    exec {fd}>>"$dir/slot-$i.lock" || continue
    if flock -n "$fd"; then
      if ((paired)) && ! flock -n "$second"; then
        exec {fd}>&-
        return 1
      fi
      if ((big)) && ! flock -n "$bigfd"; then
        if ((paired)); then flock -u "$second"; fi
        exec {fd}>&-
        return 1
      fi
      # A waiter can reclaim an earlier place between our poll and this lock. Keep the
      # slot only if the other free slots still leave room for everyone ahead. A focused
      # run can have taken the side slot meanwhile: two jobs at most.
      waiting=$(ahead)
      if { ((waiting > 0)) && ((waiting > $(free_slots))); } ||
          { ((count_side)) && (($(free_slots units) == 0)) &&
            ! flock -n "$dir/slot-side.lock" true 2>/dev/null; }; then
        if ((big)); then flock -u "$bigfd"; fi
        if ((paired)); then flock -u "$second"; fi
        exec {fd}>&-
        return 1
      fi
      slot=$i
      return 0
    fi
    exec {fd}>&-
  done
  return 1
}

# The side slot: a focused run beside the one unrestricted job of a small host, in the order
# focused runs came. Back off when that job has ended and two others hold the slots.
take_side() {
  ((side)) && one_running || return 1
  (($(ahead side) == 0)) || return 1
  exec {fd}>>"$dir/slot-side.lock" || return 1
  if ! flock -n "$fd" || { ! one_running && (($(free_slots units) == 0)); }; then
    exec {fd}>&-
    return 1
  fi
  slot=side
}

# whether process $1 has the file $2 open
has_open() {
  local f
  for f in /proc/"$1"/fd/[0-9]*; do
    [[ $(readlink "$f" 2>/dev/null) == "$2" ]] && return 0
  done
  return 1
}

# On Btrfs stat can report a subvolume device while /proc/locks lists the filesystem
# device. Use the inode to narrow down candidates, then check the exact slot path
# because different filesystems and subvolumes can reuse inode numbers.
lock_pid() {
  local ino pid
  ino=$(stat -Lc %i "$1" 2>/dev/null) || return
  while read -r pid; do
    if has_open "$pid" "$1"; then
      echo "$pid"
      return
    fi
  done < <(awk -v suffix=":$ino$" '$2 == "FLOCK" && $6 ~ suffix { print $5 }' /proc/locks 2>/dev/null)
}

# the jobs in the slots now. A slot's .info names the last heavy-lock.sh job in it: shown only
# while that job is in the slot. A plain `flock` of a slot file writes no .info.
holders() {
  local i pid info ids=(side)
  if ((paired)); then
    echo "  $((ram_kib / 1024)) MiB RAM: one unrestricted job uses both slot locks" \
      "(a focused e2e run can take the side slot beside it)"
  fi
  for ((i = slots + paired; i >= 1; i--)); do ids=("$i" "${ids[@]}"); done
  for i in "${ids[@]}"; do
    flock -n "$dir/slot-$i.lock" true 2>/dev/null && continue
    info=$(cat "$dir/slot-$i.info" 2>/dev/null)
    pid=${info#pid } pid=${pid%% *}
    if [[ $pid =~ ^[0-9]+$ ]] && has_open "$pid" "$real_dir/slot-$i.lock"; then
      echo "  slot $i: $info"
      continue
    fi
    pid=$(lock_pid "$real_dir/slot-$i.lock")
    if [[ -n $pid ]]; then
      local since cwd cmd
      since=$(date -d "$(LC_ALL=C ps -o lstart= -p "$pid")" +%H:%M:%S 2>/dev/null)
      cwd=$(readlink "/proc/$pid/cwd" 2>/dev/null)
      cmd=$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null)
      echo "  slot $i: pid $pid since ${since:-?} in ${cwd/#"$HOME"/\~}: ${cmd% }" \
        "(a plain flock, not heavy-lock.sh)"
    else
      echo "  slot $i: (unknown job)"
    fi
  done
}

# Ctrl-Z would stop this script while its ticket holds up the queue, and later while the job in
# its own group runs on (passing it on doesn't survive the resume): ignore it, stop a job with
# Ctrl-C. (Not for the job itself: a child would inherit the ignored signal.)
trap '' TSTP
# Only numeric fields and a fixed profile name. Never persist command lines.
metrics="${OWM_HEAVY_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/openwebmap}/heavy.tsv"
mkdir -p "${metrics%/*}" || metrics=/dev/null
cpu_used() {
  if [[ -n $cg && -r $cg/cpu.stat ]]; then awk '/^usage_usec / {print $2}' "$cg/cpu.stat"; else echo 0; fi
}
record() {
  local peak=- cpu_us=-
  if [[ -n $cg && -r $cg/memory.peak ]]; then
    peak=$(<"$cg/memory.peak")
    cpu_us=$(( $(cpu_used) - before ))
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$(date +%s)" "$profile" "$((began-start))" \
    "$((SECONDS-began))" "$peak" "$cpu_us" "$1" "$stopped_by" "$max_hold" >>"$metrics"
}
stopped_by=0
start=$SECONDS next_report=$SECONDS
until { (($(ahead) < $(free_slots))) && take_slot; } || take_side; do
  touch "$mine" 2>/dev/null
  if ((SECONDS - start >= timeout)); then
    echo "heavy-lock: no free slot after ${timeout}s, not started: $*" >&2
    echo "heavy-lock: started again from this checkout within $((keep_for / 60)) min, a job" \
      "keeps this place in the queue" >&2
    holders >&2
    began=$SECONDS before=$(cpu_used)
    record timeout
    exit 75
  fi
  if ((SECONDS >= next_report)); then
    echo "heavy-lock: waiting for one of $slots slots, $(ahead jobs) jobs ahead in the queue" \
      "($((SECONDS - start))/${timeout}s):" >&2
    holders >&2
    next_report=$((SECONDS + 60))
  fi
  left=$((timeout - (SECONDS - start)))
  ((left > 0)) && sleep $((left < 1 ? left : 1))
done
leave_queue
rm -f "$mine"
exec {tfd}>&-
trap - EXIT

# The watchdog's minute in seconds: shorter only in tests.
minute=${OWM_HEAVY_MINUTE:-60}
[[ $minute =~ ^[1-9][0-9]*$ ]] || usage "OWM_HEAVY_MINUTE needs whole seconds, got '$minute'"
deadline=$(($(date +%s) + max_hold * minute))
hold_until=$(date -d "@$deadline" +%H:%M)
echo "pid $$ since $(date +%H:%M:%S), at most until $hold_until, in ${PWD/#"$HOME"/\~}: $*" \
  >"$dir/slot-$slot.info"
if ((paired)); then echo "pid $$ (reserved with slot 1)" >"$dir/slot-2.info"; fi
got="slot $slot"
((SECONDS > start)) && got="slot $slot after $((SECONDS - start))s"
echo "heavy-lock: got $got, until $hold_until at most ($max_hold min, --max-hold MIN for more)" >&2

began=$SECONDS before=$(cpu_used)
export OWM_HEAVY_LOCKED=1
# The job runs in the background, so that this script can pass signals on, and in a process
# group of its own (set -m), so that they reach everything it started: a background job of a
# script would ignore SIGINT, and a signal to its pid alone would miss Gradle's or
# Playwright's children. Without the lock's fd, and without stdin: a background group that
# reads the terminal would be stopped.
set -m
trap - TSTP
pdeath=()
command -v setpriv >/dev/null && pdeath=(setpriv --pdeathsig TERM --)
# The job can already be running before we even save $!. Catch signals before forking,
# then switch to forwarding before checking what arrived during startup.
pending=()
trap 'pending+=(TERM)' TERM
trap 'pending+=(INT)' INT
# The command is the first job. During CHLD, Bash's jobs table still distinguishes
# a command killed by SIGTERM ("Terminated") from one that called exit 143 ("Exit 143").
status_file="$dir/slot-$slot.status"
trap 'LC_ALL=C jobs -l >"$status_file"' CHLD
# Close each lock (an unused one names the slot's fd again).
((paired)) || second=$fd
((big)) || bigfd=$fd
"${pdeath[@]}" "$@" {fd}>&- {second}>&- {bigfd}>&- </dev/null &
job=$!
trap '' TSTP
# A harness can kill the caller's whole group with SIGKILL when its shell exits.
# setpriv then stops only the batch leader. This coprocess has its own group (set -m)
# and another copy of the slot fd. Only the wrapper can write to its pipe: EOF means
# the wrapper died before it could tell us how the job ended.
#
# The watchdog runs in the guard, too: it holds the slot, has a group of its own and outlives
# the wrapper. Once a minute it looks at the job: its cgroup (the scope, without the wrapper and
# the guard), or else its process group. A job is idle in a minute where it used less than 1% of
# one core and read or wrote less than 64 KiB (rchar + wchar: files and pipes), and no process
# of it started. That counts a download (the bytes it writes), a browser test (CPU) and a script
# that waits for a server (its polls start processes) as working. It doesn't see work done
# outside the job's processes: a reused Gradle daemon, a Docker container. So by default only
# web tests have an idle limit. A job idle for --idle minutes in a row, or past its --max-hold,
# gets SIGTERM, SIGKILL after the grace time. Its exit status tells the wrapper why (1 idle,
# 2 limit). A `docker run` without --init may leave its container running.
coproc GUARD {
  # A signal sent to the whole process tree mustn't end the guard before the job, nor a
  # stderr that has gone away (a harness that stopped reading) its messages.
  trap '' INT TERM PIPE
  grace=${OWM_HEAVY_GRACE:-30} stopped=0 idle_for=0 first=1 clk=$(getconf CLK_TCK 2>/dev/null)
  [[ $clk =~ ^[1-9][0-9]*$ ]] || clk=100
  declare -A cpu_of=() io_of=()
  linger() {
    local end=$((SECONDS + grace))
    while kill -0 -- "-$job" 2>/dev/null && ((SECONDS < end)); do sleep 0.2; done
  }
  # whether the job did something since the last look (builtins only: a child of ours
  # would count as the job's in its cgroup)
  active() {
    local pids=() p f line fields cpu=0 io=0 c b k v n=0
    if [[ -n $cg ]]; then
      mapfile -t pids 2>/dev/null <"$cg/cgroup.procs"
    else
      for f in /proc/[0-9]*/stat; do
        read -r line 2>/dev/null <"$f" || continue
        read -ra fields <<<"${line##*) }"
        [[ ${fields[2]} == "$job" ]] && p=${f#/proc/} && pids+=("${p%/stat}")
      done
    fi
    local -A seen=()
    for p in "${pids[@]}"; do
      [[ $p == "$$" || $p == "$BASHPID" ]] && continue
      read -r line 2>/dev/null <"/proc/$p/stat" || continue
      read -ra fields <<<"${line##*) }"
      # utime, stime, and those of its children that have ended
      c=$((fields[11] + fields[12] + fields[13] + fields[14])) b=0
      while read -r k v; do
        [[ $k == rchar: || $k == wchar: ]] && b=$((b + v))
      done 2>/dev/null <"/proc/$p/io"
      # A process new since the last look is activity in itself (a poll of a device).
      if [[ -n ${cpu_of[$p]+1} ]]; then
        cpu=$((cpu + c - cpu_of[$p])) io=$((io + b - io_of[$p]))
      elif ((${#cpu_of[@]})); then
        io=$((io + 65536))
      fi
      seen[$p]=1 cpu_of[$p]=$c io_of[$p]=$b n=$((n + 1))
    done
    for p in "${!cpu_of[@]}"; do
      [[ ${seen[$p]:-} ]] || unset "cpu_of[$p]" "io_of[$p]"
    done
    # Not a single process of the job to look at: we can't tell, so it isn't idle.
    ((!n || cpu * 100 >= minute * clk || io >= 65536))
  }
  # 0 to let the job run on, 1 idle, 2 over its time
  check() {
    local now
    printf -v now '%(%s)T' -1
    ((now >= deadline)) && return 2
    ((idle)) || return 0
    if active || ((first)); then idle_for=0; else idle_for=$((idle_for + 1)); fi
    first=0
    ((idle_for < idle)) || return 1
  }
  stop() {
    stopped=$1
    if ((stopped == 1)); then
      echo "heavy-lock: the job has used no CPU or I/O for $idle min: stopping it to free" \
        "slot $slot (--idle MIN for another limit, 0 for none)" >&2
    else
      echo "heavy-lock: the job has held slot $slot for its limit of $max_hold min: stopping" \
        "it (--max-hold MIN for a longer job)" >&2
    fi
    kill -TERM -- "-$job" 2>/dev/null
    linger
    if kill -KILL -- "-$job" 2>/dev/null; then
      echo "heavy-lock: the job was still running ${grace}s after SIGTERM: killed it" >&2
    fi
  }
  action=""
  while :; do
    TMOUT=0 read -r -t "$minute" action
    status=$?
    ((status == 0)) && break
    # end of input: the wrapper died before it could tell us how the job ended
    ((status > 128)) || { action=gone && break; }
    ((stopped)) && continue
    check || stop $?
  done
  if [[ $action == gone ]]; then kill -TERM -- "-$job" 2>/dev/null; fi
  if [[ $action != "done" ]]; then linger; fi
  exit "$stopped"
}
guard=$!
# Job control only for those forks. Stop tracking changes like SIGSTOP from now on.
set +m
declare -A forwarded=()
forward() {
  forwarded[$1]=1
  kill -s "$1" -- "-$job" 2>/dev/null
}
trap 'forward TERM' TERM
trap 'forward INT' INT
for signal in "${pending[@]}"; do forward "$signal"; done
wait_for_exit() {
  local status
  while :; do
    wait "$1"
    status=$?
    # A stop recorded before set +m makes wait return the same status on every retry
    # (STOP, TSTP, TTIN, TTOU). Wait for the pid to go away, then get its final status.
    # Pause on the guard's idle output pipe: a sleep child would also fire our CHLD trap.
    if ((status >= 147 && status <= 150)); then
      while kill -0 "$1" 2>/dev/null; do read -rt 0.1 -u "${GUARD[0]}" _; done
      wait "$1"
      return $?
    fi
    # wait returns early (>128) when a trapped signal arrives. If the process has ended since,
    # that status is still the signal's: ask again for its own.
    kill -0 "$1" 2>/dev/null && continue
    wait "$1"
    return $?
  done
}
wait_for_exit "$job"
rc=$?
trap - CHLD
# If just the batch was killed, its children are still running and our TERM trap never ran.
if [[ -z ${forwarded[TERM]:-} && $rc == 143 ]] && read -r _ pid state _ <"$status_file" &&
    [[ $pid == "$job" && $state == Terminated ]]; then
  forward TERM
fi
rm -f "$status_file"
# After a signal, what the job started (Playwright's browsers, Gradle's workers) may still be
# shutting down. Without one, a process left in the group is a daemon: it doesn't keep the slot.
if ((${#forwarded[@]})); then
  echo wait
else
  echo "done"
fi >&"${GUARD[1]}"
wait_for_exit "$guard"
stopped_by=$?
((stopped_by <= 2)) || stopped_by=0
record "$rc"
exit "$rc"
