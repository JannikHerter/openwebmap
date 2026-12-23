#!/usr/bin/env bash
# Runs a command and says what it took of the machine: time, the most memory in use at once
# (all processes and containers, without the page cache) and the least free disk. In a GitHub
# job also as a line of its summary. The runner has 16 GB, and how close a data build comes to
# that is what says how many countries still fit.
#
#   scripts/ci/measure.sh <label> <command …>
set -uo pipefail
label=$1
shift
log="$(mktemp)"
used() { awk '/^MemTotal/ {t = $2} /^MemAvailable/ {a = $2} END {print int((t - a) / 1024)}' /proc/meminfo; }
free() { df -BM --output=avail . | tail -n 1 | tr -dc 0-9; }
before_mem=$(used) before_disk=$(free)
(while :; do echo "$(used) $(free)"; sleep 2; done >"$log") &
sampler=$!
start=$SECONDS
"$@"
code=$?
kill "$sampler" 2>/dev/null
wait "$sampler" 2>/dev/null
read -r mem disk < <(echo "$(used) $(free)" | cat "$log" - |
  awk 'NR == 1 {m = $1; d = $2} {if ($1 > m) m = $1; if ($2 < d) d = $2} END {print m, d}')
rm -f "$log"
took=$((SECONDS - start))
line="$(printf '%d:%02d min, memory +%d MB (peak %d), disk -%d MB (%d left), exit %d' \
  $((took / 60)) $((took % 60)) $((mem - before_mem)) "$mem" $((before_disk - disk)) "$disk" "$code")"
echo "==> $label: $line"
[[ -z ${GITHUB_STEP_SUMMARY:-} ]] || echo "- **$label**: $line" >>"$GITHUB_STEP_SUMMARY"
exit "$code"
