# shellcheck shell=bash
# Sourced. The themes: map layers that only some views need (switched on, or from close by), each an
# archive of its own, data/tiles/<theme>.pmtiles, that no other view loads. build-overlays.sh has a
# part for each (build_<theme>), build-offline.sh cuts them for the Android app's regions and
# remote-build.sh brings them to the serve host. A name is lowercase letters.
#
#   pistes   ski pistes and lifts (docs/data-sources/pistes.md)
#   trees    mapped trees and tree rows (docs/data-sources/trees.md)
# shellcheck disable=SC2034 # used by the scripts that source it
THEMES=(pistes trees)
# The last zoom of a theme's tiles in the app's regions, where it isn't the map's.
# shellcheck disable=SC2034
declare -A THEME_MAXZOOM=([trees]=15)
