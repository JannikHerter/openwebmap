# The whole browser measurement: all.sh PREFIX [RUNS=2]. 30 ms one way with 20 Mbit/s and 75 ms with 1.6 Mbit/s at the same time; a CPU 4× slower.
# Needs a build that says which text the results are for: measure.sh
B=$(cd "$(dirname "$0")" && pwd); P=$1; cd /home/jannikh/.t3/worktrees/openwebmap/engine-search-browser
one() { for i in $(seq $1); do echo "$(date +%T) $P-$2-$i load $(cut -d' ' -f1-3 /proc/loadavg)"; SLOW=4 bash $B/run.sh $P-$2-$i $3 $4 2>&1 | tail -2; done; }
one ${2:-2} 4g 30 20 & one ${2:-2} slow 75 1.6 & wait
echo "$(date +%T) end load $(cut -d' ' -f1-3 /proc/loadavg)"
