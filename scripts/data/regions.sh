# Region definition shared by the data scripts.
# A region is a list of Geofabrik extracts + Photon country dumps + a bounding box for tiles.
# To add a country: append it to the three lists and widen the bbox.

GEOFABRIK_EXTRACTS=(
  "europe/germany"
  "europe/netherlands"
  "europe/belgium"
  "europe/luxembourg"
)
# GraphHopper's download folder spells it "luxemburg"
PHOTON_COUNTRIES=(
  "europe/germany"
  "europe/netherlands"
  "europe/belgium"
  "europe/luxemburg"
)
# west,south,east,north — also update REGION_BOUNDS in apps/web/src/config.ts
TILES_BBOX="2.5,47.2,15.1,55.1"
