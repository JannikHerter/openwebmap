package org.openwebmap.app.map

import com.google.gson.JsonObject
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.Point
import org.openwebmap.app.core.model.FiresData
import org.openwebmap.app.core.model.burntAt
import org.openwebmap.app.core.model.kind
import org.openwebmap.app.core.model.spotsAt

/** The wildfire layer's colours (web: fires/FiresLayer.tsx `addLayers`). */
internal const val FIRE_NEW = 0xFFF03A0C
internal const val FIRE_OLDER = 0xFFFFB46B
internal const val FIRE_EDGE = 0xFF6B1200

/** The hatching of burnt land: brown on the light map, sand on the dark one and on photos. */
internal fun burntColor(dark: Boolean): Int = if (dark) 0xFFE2B488.toInt() else 0xFF5C3012.toInt()

/** Heat that satellites saw and burnt land, as the map takes them. */
class FireShapes(val spots: FeatureCollection, val burnt: FeatureCollection) {
    companion object {
        /** Not on the main thread: a bad August day has 15,000 dots. */
        fun of(data: FiresData, nowMs: Long) = FireShapes(
            FeatureCollection.fromFeatures(
                data.spotsAt(nowMs).map { s ->
                    Feature.fromGeometry(Point.fromLngLat(s.lngLat.lon, s.lngLat.lat), JsonObject().apply { addProperty("kind", s.kind(nowMs)) })
                },
            ),
            FeatureCollection.fromFeatures(data.burntAt(nowMs).map { Feature.fromGeometry(multiPolygon(it.area.polygons)) }),
        )
    }
}
