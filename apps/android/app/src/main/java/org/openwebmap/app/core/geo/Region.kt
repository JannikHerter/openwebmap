package org.openwebmap.app.core.geo

/**
 * Region the deployment has data for: Germany, the Netherlands, Belgium and Luxembourg. Keep
 * in sync with apps/web/src/config.ts and TILES_BBOX in scripts/data/regions.sh; outside it
 * there are no map tiles and no routes.
 */
val REGION_BOUNDS = BBox(2.5, 47.2, 15.1, 55.1)

/** The four countries themselves: the first view of a new user. */
val COUNTRIES_BOUNDS = BBox(2.54, 49.45, 15.04, 55.06)
