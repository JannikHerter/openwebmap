# shellcheck shell=bash
# Sourced. The themes: map layers somebody switches on for a purpose, each an archive of its own,
# data/tiles/<theme>.pmtiles, that nobody else loads. build-overlays.sh has a part for each
# (build_<theme>), build-offline.sh cuts them for the Android app's regions and remote-build.sh
# brings them to the serve host. A name is lowercase letters.
#
#   pistes      ski pistes and lifts (docs/data-sources/pistes.md)
#   cycleways   cycle tracks and lanes (docs/data-sources/cycleways.md)
#   trails      how hard paths are, huts, shelters, drinking water (docs/data-sources/trails.md)
# shellcheck disable=SC2034 # used by the scripts that source it
THEMES=(pistes cycleways trails)
