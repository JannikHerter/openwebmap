# shellcheck shell=bash
# Sourced by the scripts that build our map layers. The caller defines DATA and `run` (a command
# in the datatools container with $DATA mounted at /data).

# What the layer scripts read from OSM: the union of their own filters. Each still filters for
# itself, so a tag it asks for has to be here too (test/filter-layer.test.ts checks that).
# shellcheck disable=SC2054 # the commas are osmium's
LAYER_FILTERS=(
  # build-overlays.sh: routes, indoor maps, junctions, extra POIs, car parks
  r/route=hiking,foot,bicycle,mtb nwr/indoor=room,corridor,area,level n/rcn_ref n/rwn_ref
  nwr/healthcare nwr/office nwr/amenity=place_of_worship wr/amenity=toilets
  wr/leisure=playground nwr/park_ride nwr/hiking=yes
  # build-overlays.sh pistes
  wr/piste:type r/route=piste,ski w/railway=funicular
  w/aerialway=cable_car,gondola,mixed_lift,chair_lift,drag_lift,t-bar,j-bar,platter,rope_tow,magic_carpet
  # build-overlays.sh cycleways
  w/highway=cycleway w/cycleway w/cycleway:left w/cycleway:right w/cycleway:both
  w/bicycle_road=yes w/cyclestreet=yes w/bicycle=designated w/sidewalk:bicycle=designated
  w/sidewalk:both:bicycle=designated w/sidewalk:left:bicycle=designated
  w/sidewalk:right:bicycle=designated
  # build-overlays.sh trails (its huts, shelters and most of its water: build-overture.sh's)
  w/sac_scale w/highway=via_ferrata nwr/drinking_water=yes
  # build-venues.sh
  wr/shop=mall,department_store wr/building=train_station wr/public_transport=station
  wr/railway=station wr/aeroway=terminal,aerodrome wr/tourism=museum,zoo,theme_park
  wr/amenity=hospital,university,exhibition_centre,conference_centre wr/leisure=stadium
  # build-transit-lines.sh
  r/route=train,light_rail,subway,tram,monorail,bus,trolleybus,ferry r/route_master
  n/railway=station,halt,tram_stop
  # build-overture.sh (worship names are among the amenities)
  nwr/shop nwr/amenity nwr/craft nwr/tourism nwr/leisure nwr/club nwr/disused:shop
  nwr/disused:amenity nwr/man_made=works nwr/industrial nwr/landuse=industrial,commercial,retail
  # download.sh lez and boundaries
  r/boundary=low_emission_zone,administrative,political w/boundary=low_emission_zone
)

# layers_input: sets LAYERS_PBF, the path (below $DATA) of the OSM extract the layer scripts
# read: data/layers/layers.osm.pbf, the region's extract with only what LAYER_FILTERS keeps.
# Made once per extract, by whichever script comes first (they run side by side); a pass over it
# costs a tenth of one over the region's. The scripts' results are the same: a filter keeps
# every object it matches with everything that object refers to.
# LAYERS_READY=1: take the file as it is (a GitHub runner, which gets it without the region's).
layers_input() {
  local dir="$DATA/layers" region="$DATA/valhalla/region.osm.pbf" want
  LAYERS_PBF=layers/layers.osm.pbf
  if [[ ${LAYERS_READY:-0} == 1 ]]; then
    [[ -s $DATA/$LAYERS_PBF ]] || { echo "LAYERS_READY=1, but no $DATA/$LAYERS_PBF" >&2; return 1; }
    return 0
  fi
  [[ -s $region ]] || { echo "no $region — run: scripts/data/download.sh osm" >&2; return 1; }
  mkdir -p "$dir"
  want="$(stat -Lc '%d %i %s %y' "$region") ${LAYER_FILTERS[*]}"
  (
    flock 9
    [[ -s $DATA/$LAYERS_PBF && -f $dir/stamp && $(<"$dir/stamp") == "$want" ]] && exit 0
    echo "==> what the map layers need of the OSM extract (data/$LAYERS_PBF)"
    rm -f "$dir/stamp"
    run osmium tags-filter /data/valhalla/region.osm.pbf "${LAYER_FILTERS[@]}" \
      -o /data/layers/.layers.osm.pbf --overwrite || exit 1
    mv "$dir/.layers.osm.pbf" "$DATA/$LAYERS_PBF"
    echo "$want" >"$dir/stamp"
  ) 9>>"$dir/.lock"
}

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
