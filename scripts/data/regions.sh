# Region definition shared by the data scripts.
# A region is a list of Geofabrik extracts + Photon country dumps + country boundary
# relations + a bounding box for tiles.
# To add a country: append it to the four lists and widen the bbox.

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
# OSM relation ids of the countries' boundaries (admin_level=2), fetched complete for
# Valhalla's admins.sqlite (see download_boundaries in download.sh). Look them up on
# openstreetmap.org (search the country, "boundary=administrative, admin_level=2"); for a
# kingdom/overseas country use the admin_level=2 relation, not the mainland one.
COUNTRY_RELATIONS=(
  51477   # Deutschland
  2323309 # Nederland (Koninkrijk der Nederlanden; 47796 is only the European part, level 3)
  52411   # België / Belgique / Belgien
  2171347 # Lëtzebuerg
)
# west,south,east,north — also update REGION_BOUNDS in apps/web/src/config.ts
TILES_BBOX="2.5,47.2,15.1,55.1"
