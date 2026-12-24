#!/bin/bash
# sample.sh <geofabrik country> <register name> "<name:w,s,e,n> …"   samples of a country: samples/<name>.osm.pbf, .jsonl.zst, registers/<name>.tsv
# (what the trial on GitHub does, here: 2 cores, 3 GB). The downloads go to tmp/ and stay until you delete them.
set -e; W=/home/jannikh/.t3/projects/openwebmap/data/research/moonshots-2026-12/work/address-rules; cd $W; mkdir -p tmp samples; c=$1 t=$2
get() { [ -s $2 ] || { curl -fsSL --retry 8 --retry-delay 20 -o $2.part $1; mv $2.part $2; }; }
get https://download.geofabrik.de/europe/$c-261219.osm.pbf tmp/$c.osm.pbf & a=$!
get https://download1.graphhopper.com/public/europe/$c/photon-dump-$c-release-261220.jsonl.zst tmp/$c.jsonl.zst & b=$!
wait $a; wait $b
docker image inspect owm-osmium >/dev/null 2>&1 || printf 'FROM debian:trixie-slim\nRUN apt-get update -qq && apt-get install -yqq osmium-tool zstd python3\n' | docker build -q -t owm-osmium - >/dev/null
docker run --rm --network none --cpus 2 --memory 4g -u $(id -u):$(id -g) -v $W:/w -w /w owm-osmium bash -ec '
c=$1 t=$2 boxes=$3
[ -s tmp/$c.some.pbf ] || osmium tags-filter --no-progress tmp/$c.osm.pbf -O -o tmp/$c.some.pbf "nwr/name,name:*,alt_name,old_name,loc_name,official_name,short_name,int_name" "nwr/addr:*" nwr/postal_code nwr/boundary=postal_code r/type=associatedStreet,street
for b in $boxes; do osmium extract --no-progress -s smart -S types=any -b ${b#*:} tmp/$c.some.pbf -O -o samples/${b%%:*}.osm.pbf; done
python3 -I - "$c" "$t" "$boxes" <<P
import sys, subprocess
c, t, boxes = sys.argv[1:]
boxes = {b.split(":")[0]: [float(v) for v in b.split(":")[1].split(",")] for b in boxes.split()}
def split(lines, place, out):
    for line in lines:
        lon, lat = place(line)
        for n, b in boxes.items():
            if b[0] <= lon <= b[2] and b[1] <= lat <= b[3]: out[n].write(line)
out = {n: open(f"registers/{n}.tsv", "wb") for n in boxes}
split(open(f"registers/{t}.tsv", "rb"), lambda l: map(float, l.split(b"\t", 2)[:2]), out)
for f in out.values(): f.close()
ps = {n: subprocess.Popen(["zstd", "-q", "-f", "-o", f"samples/{n}.jsonl.zst"], stdin=subprocess.PIPE) for n in boxes}
def centre(l):
    at = l.find(b"\"centroid\":[")
    return (999, 999) if at < 0 else map(float, l[at + 12:l.index(b"]", at)].split(b","))
split(subprocess.Popen(["zstd", "-dc", f"tmp/{c}.jsonl.zst"], stdout=subprocess.PIPE).stdout, centre, {n: p.stdin for n, p in ps.items()})
for p in ps.values(): p.stdin.close(); p.wait()
P' - "$c" "$t" "$3"
for b in $3; do n=${b%%:*}; rm -rf osm/$n; $W/target/release/owm-living build samples/$n.osm.pbf osm/$n 2 2>&1 | tail -1; done
du -sh samples osm tmp
