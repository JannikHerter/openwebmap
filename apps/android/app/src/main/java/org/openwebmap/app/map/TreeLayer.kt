package org.openwebmap.app.map

import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory.circleColor
import org.maplibre.android.style.layers.PropertyFactory.circleOpacity
import org.maplibre.android.style.layers.PropertyFactory.circlePitchAlignment
import org.maplibre.android.style.layers.PropertyFactory.circlePitchScale
import org.maplibre.android.style.layers.PropertyFactory.circleRadius
import org.maplibre.android.style.layers.PropertyFactory.lineCap
import org.maplibre.android.style.layers.PropertyFactory.lineColor
import org.maplibre.android.style.layers.PropertyFactory.lineJoin
import org.maplibre.android.style.layers.PropertyFactory.lineOpacity
import org.maplibre.android.style.layers.PropertyFactory.lineWidth
import org.maplibre.android.style.sources.VectorSource
import org.openwebmap.app.core.offline.TREES
import org.openwebmap.app.core.offline.themeOf
import org.openwebmap.app.data.ARCHIVE_TOKEN
import kotlin.math.pow

/** The trees are drawn from this zoom on (web: App.tsx `TREES_FROM`). */
internal const val TREES_FROM = 17.0
internal const val LAYER_TREES = "owm-trees"
internal const val LAYER_TREE_ROWS = "owm-tree-rows"
/** The first basemap layer above the flat buildings: ways and streets are drawn over the trees. */
private const val ABOVE_TREES = "roads_runway"
private const val SRC_TREES = "owm-trees"

/**
 * The address of the trees' tiles, null: there are none here. `offlineBytes`: the size of the
 * region's; 0: no tree in it, null: it is from before them. `token`: `ArchiveVersions.token`.
 */
internal fun treeTiles(serverUrl: String, offlineMap: String?, offlineBytes: Long?, missing: Boolean, token: (String) -> String): String? = when {
    offlineMap != null -> if ((offlineBytes ?: 0) > 0) "pmtiles://file://${themeOf(offlineMap, TREES)}" else null
    serverUrl.isEmpty() || missing -> null
    else -> (serverUrl + ArchiveVersions.TREES_PATH).let { "pmtiles://$it?$ARCHIVE_TOKEN=${token(it)}" }
}

/**
 * The mapped trees on a tilted map: flat crowns on the ground, with the web's numbers
 * (map/trees.ts, docs/data-sources/trees.md). Their source is only in the style while they are
 * shown: a flat map, or one further out, asks for nothing of them.
 */
internal class TreeLayer {
    private var shown: String? = null

    /** The style is another one, without them. */
    fun onNewStyle() {
        shown = null
    }

    /** The trees from these tiles; null: none. */
    fun show(style: Style, tiles: String?, dark: Boolean) {
        if (tiles == shown) return
        style.removeLayer(LAYER_TREES)
        style.removeLayer(LAYER_TREE_ROWS)
        style.removeSource(SRC_TREES)
        shown = tiles
        if (tiles == null || style.getLayer(ABOVE_TREES) == null) return
        val color = if (dark) "#2f5d43" else "#8fc08a"
        style.addSource(VectorSource(SRC_TREES, tiles))
        val rows = LineLayer(LAYER_TREE_ROWS, SRC_TREES).withSourceLayer("rows").withProperties(
            lineCap(Property.LINE_CAP_ROUND),
            lineJoin(Property.LINE_JOIN_ROUND),
            lineColor(color),
            lineOpacity(0.5f),
            // as wide as a crown of unknown size
            lineWidth(pixels("6")),
        )
        val trees = CircleLayer(LAYER_TREES, SRC_TREES).withSourceLayer("trees").withProperties(
            circleColor(color),
            circleOpacity(0.7f),
            circlePitchAlignment(Property.CIRCLE_PITCH_ALIGNMENT_MAP),
            circlePitchScale(Property.CIRCLE_PITCH_SCALE_MAP),
            // no size mapped: a small one, about 4 m wide in the middle of Europe
            circleRadius(pixels("""["coalesce",["get","r"],3]""")),
        )
        for (layer in listOf(rows, trees)) {
            layer.minZoom = TREES_FROM.toFloat()
            style.addLayerBelow(layer, ABOVE_TREES)
        }
    }

    /** A length in metres of the Mercator map (`r` of the tiles) in pixels. */
    private fun pixels(metres: String): Expression {
        fun at(zoom: Int) = """$zoom,["*",$metres,${512 * 2.0.pow(zoom) / 40_075_017}]"""
        return Expression.raw("""["interpolate",["exponential",2],["zoom"],${at(17)},${at(24)}]""")
    }
}
