# Region definition shared by the data scripts.
# A region is a list of Geofabrik extracts + Photon country dumps + a bounding box for tiles.
# To add a country: append it to the three lists and widen the bbox.

GEOFABRIK_EXTRACTS=(
  "europe/germany"
  "europe/netherlands"
)
PHOTON_COUNTRIES=(
  "europe/germany"
  "europe/netherlands"
)
# west,south,east,north
TILES_BBOX="3.2,47.2,15.1,55.1"
