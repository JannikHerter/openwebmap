package org.openwebmap.app.core.offline

import kotlinx.serialization.json.Json
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.servedRegion
import kotlin.math.roundToInt

/** A rectangle of whole corridor cells. Its id also identifies a stopped download after a restart. */
data class OfflineBox private constructor(val bounds: BBox, val columns: Int, val rows: Int) {
    val center = LngLat((bounds.west + bounds.east) / 2, (bounds.south + bounds.north) / 2)
    private val first = cellAt(LngLat(bounds.west, bounds.south))
    val id = "box-$first-$columns-$rows"
    val cells: List<Int> get() = List(columns * rows) { first + it / columns * CELL_COLS + it % columns }

    /** Add and remove on the same side of a tie, so + followed by − returns to the same box. */
    fun resize(columns: Int = this.columns, rows: Int = this.rows): OfflineBox {
        val lon = center.lon - if (columns < this.columns) CELL_DEG / 2 else 0.0
        val lat = center.lat - if (rows < this.rows) CELL_DEG / 2 else 0.0
        return around(LngLat(lon, lat), columns, rows)
    }

    /** Edge cells can extend beyond the data. Never add a row or column wholly outside it. */
    val supported: Boolean get() = with(bounds) {
        servedRegion.value.boxes.any { region ->
            west + CELL_DEG > region.west && south + CELL_DEG > region.south &&
                east - CELL_DEG < region.east && north - CELL_DEG < region.north
        }
    }

    /** A full rectangle can use the regular region store and its lifetime. Only route strips need a cell mask. */
    fun region(json: String, name: String): OfflineRegion? {
        val info = runCatching { decoder.decodeFromString<AreaInfo>(json) }.getOrNull() ?: return null
        val area = areaRegion(cells, info) ?: return null
        if (area.bounds != bounds || !supported) return null
        return area.copy(id = id, name = name, cells = emptyList())
    }

    companion object {
        private val decoder = Json { ignoreUnknownKeys = true }
        private val pattern = Regex("box-([0-9]{1,7})-([0-9]{1,3})-([0-9]{1,3})")

        fun around(at: LngLat, columns: Int = 1, rows: Int = 1): OfflineBox {
            require(columns in 1..MAX_AREA_CELLS && rows in 1..MAX_AREA_CELLS / columns)
            // Even an unavailable selection must fit on the map while panning near the poles.
            val west = ((at.lon / CELL_DEG - columns / 2.0).roundToInt() * CELL_DEG).coerceIn(-180.0, 180.0 - columns * CELL_DEG)
            val south = ((at.lat / CELL_DEG - rows / 2.0).roundToInt() * CELL_DEG).coerceIn(-85.0, 85.0 - rows * CELL_DEG)
            return OfflineBox(BBox(west, south, west + columns * CELL_DEG, south + rows * CELL_DEG), columns, rows)
        }

        fun fromId(id: String): OfflineBox? {
            val match = pattern.matchEntire(id) ?: return null
            val (first, columns, rows) = match.groupValues.drop(1).map { it.toInt() }
            if (columns !in 1..MAX_AREA_CELLS || rows !in 1..MAX_AREA_CELLS / columns) return null
            val west = (first % CELL_COLS) * CELL_DEG - 180
            val south = (first / CELL_COLS) * CELL_DEG - 90
            val center = LngLat(west + columns * CELL_DEG / 2, south + rows * CELL_DEG / 2)
            return around(center, columns, rows).takeIf { it.id == id }
        }
    }
}
