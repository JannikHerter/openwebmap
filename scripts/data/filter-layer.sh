# shellcheck shell=bash
# filter_layer <work dir on the host> <extract in the container> <filters ...>
# The caller's run function runs osmium with that directory as its working directory.
filter_layer() {
  local work=$1 ordered
  shift
  run osmium tags-filter "$@" -o filtered.osm.pbf --overwrite
  # download.sh merges the country files in OSM order and tags-filter keeps
  # that order. Check in a streaming pass. Sorting holds the decoded file in
  # RAM, so reserve it for e.g. an unsorted custom IN= extract.
  ordered=$(run osmium fileinfo -e --no-crc -g data.objects_ordered filtered.osm.pbf)
  if [[ $ordered != yes ]]; then
    run osmium sort filtered.osm.pbf -o sorted.osm.pbf --overwrite
    mv "$work/sorted.osm.pbf" "$work/filtered.osm.pbf"
  fi
}
