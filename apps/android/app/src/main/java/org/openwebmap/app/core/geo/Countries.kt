package org.openwebmap.app.core.geo

import kotlin.math.max
import kotlin.math.min

/*
 * Which European country a point is in, a port of packages/shared/src/countries.ts. The borders
 * (Borders.kt, from OSM) are up to ~330 m off on land, so a house right at a border can come out
 * on the wrong side: where the search index says a place's country, that comes first. The
 * territorial waters count.
 */

private open class Extent {
    var west = 180.0
    var south = 90.0
    var east = -180.0
    var north = -90.0

    fun grow(w: Double, s: Double, e: Double, n: Double) {
        west = min(west, w)
        south = min(south, s)
        east = max(east, e)
        north = max(north, n)
    }
}

private class BorderLine(text: String) : Extent() {
    // x, y, x, y …: compact, and quick to walk through
    private val points: DoubleArray

    init {
        val small = text.startsWith("5")
        val line = decodePolyline(if (small) text.drop(1) else text, if (small) 5 else 3)
        points = DoubleArray(line.size * 2)
        line.forEachIndexed { i, p ->
            points[2 * i] = p.lon
            points[2 * i + 1] = p.lat
            grow(p.lon, p.lat, p.lon, p.lat)
        }
    }

    /** Whether a ray from the point to the east crosses the line an odd number of times. */
    fun crosses(x: Double, y: Double): Boolean {
        if (y < south || y >= north || x >= east) return false
        val last = points.size - 2
        // all of it is to the east: only its ends matter
        if (x < west) return (points[1] > y) != (points[last + 1] > y)
        var odd = false
        for (i in 0 until last step 2) {
            val y1 = points[i + 1]
            val y2 = points[i + 3]
            if ((y1 > y) == (y2 > y)) continue
            if (x < (points[i + 2] - points[i]) * (y - y1) / (y2 - y1) + points[i]) odd = !odd
        }
        return odd
    }
}

private class CountryBorder(val code: String, val lines: List<BorderLine>) : Extent() {
    init {
        for (l in lines) grow(l.west, l.south, l.east, l.north)
    }
}

private val COUNTRY_BORDERS: List<CountryBorder> by lazy {
    val lines = BORDER_LINES.flatMap { it.split(" ") }.map(::BorderLine)
    BORDERS.map { (code, runs) ->
        CountryBorder(
            code,
            runs.split(",").flatMap { run ->
                val ends = run.split("-").map { it.toInt() }
                lines.subList(ends.first(), ends.last() + 1)
            },
        )
    }
        // where two countries claim the same land, the smaller one gets it
        .sortedBy { (it.east - it.west) * (it.north - it.south) }
}

/** The countries whose borders we have. */
val KNOWN_COUNTRIES: Set<String> = BORDERS.map { it.first }.toSet()

/** ISO code in lower case ("de"; "xk" is Kosovo); null outside the countries we know. */
fun countryAt(p: LngLat): String? = COUNTRY_BORDERS.firstOrNull { c ->
    p.lon >= c.west && p.lon <= c.east && p.lat >= c.south && p.lat <= c.north &&
        c.lines.count { it.crosses(p.lon, p.lat) } % 2 == 1
}?.code
