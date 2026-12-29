package org.openwebmap.app.core.text

import org.openwebmap.app.core.geo.LngLat
import java.util.Locale

private const val NUM = """(-?\d{1,3}(?:[.,]\d+)?)"""

// The JVM's \s misses the non-breaking spaces in copied coordinates.
private const val SPACE = """[\s\p{Zs}]*"""
private const val DMS = """(\d{1,3}(?:[.,]\d+)?)$SPACE°$SPACE(?:(\d{1,2})['′]$SPACE)?(?:(\d{1,2}(?:[.,]\d+)?)["″]$SPACE)?([NSEWO])(\p{L}*)"""

/** Hemisphere first, degrees and decimal minutes (geocaching): "N 50° 56.4 E 6° 57.5". */
private const val HDM = """([NSEWO])\s*(\d{1,3})°?\s+(\d{1,2}(?:[.,]\d+)?)['′]?"""

private val DECIMAL = Regex("^$NUM\\s*[,; ]\\s*$NUM$")
private val DECIMAL_COMMA = Regex("(\\d),(\\d)")
private val FRACTION = Regex("[.,]\\d")
private val DMS_PART = Regex(DMS)
private val NUMBER_PREFIX = Regex("""(?:[\d.+−]|\d,|(?:^|[^NSEWO])-)\z""")
private val HDM_PAIR = Regex("^$HDM\\s*[,;]?\\s*$HDM$")

private fun num(s: String) = s.replace(",", ".").toDoubleOrNull() ?: Double.NaN

private fun dms(deg: String, min: String, sec: String, hemi: String): Double {
    val v = num(deg) + num(min.ifEmpty { "0" }) / 60 + num(sec.ifEmpty { "0" }) / 3600
    return if (hemi == "S" || hemi == "W") -v else v
}

/**
 * Coordinates typed into the search box, as people copy them: "52.5163, 13.3777" (latitude
 * first, like most map apps), "52,5163 13,3777", "52.5163°N 13.3777°E", "52°30′59″N
 * 13°22′40″E" or "N 50° 56.4 E 6° 57.5" (geocaching). Null for other searches.
 * Port of the web app's search/coords.ts.
 */
fun parseCoordinates(text: String): LngLat? {
    if (text.none { it.isDigit() }) return null
    val t = text.trim().uppercase(Locale.ROOT)
    // as written first ("52.5163,13.3777", which many apps copy without a space), then with
    // decimal commas turned into points ("52,5163 13,3777")
    for (candidate in if (',' in t) listOf(t, t.replace(DECIMAL_COMMA, "$1.$2")) else listOf(t)) {
        val m = DECIMAL.find(candidate) ?: continue
        val (a, b) = m.destructured
        // both need decimals: "12 34" is more likely a house number search
        if (!FRACTION.containsMatchIn(a) || !FRACTION.containsMatchIn(b)) continue
        LngLat(num(b), num(a)).takeIf { it.isValid }?.let { return it }
    }
    // A pair may have a caption. A match must still start at the beginning of a number.
    val parts = DMS_PART.findAll(t).toList()
    if (parts.size == 2) {
        var lat: Double? = null
        var lon: Double? = null
        for (p in parts) {
            if (NUMBER_PREFIX.containsMatchIn(t.take(p.range.first))) return null
            val (d, m, s, h, word) = p.destructured
            // DMS also accepts "North" etc. Decimal degrees take just a compass letter.
            if (FRACTION.containsMatchIn(d) && (m.isNotEmpty() || s.isNotEmpty() || word.isNotEmpty())) return null
            val v = dms(d, m, s, h)
            if (h == "N" || h == "S") lat = v else lon = v
        }
        if (lat != null && lon != null) LngLat(lon, lat).takeIf { it.isValid }?.let { return it }
    }
    HDM_PAIR.find(t)?.let { m ->
        val g = m.groupValues
        var lat: Double? = null
        var lon: Double? = null
        for ((h, d, min) in listOf(Triple(g[1], g[2], g[3]), Triple(g[4], g[5], g[6]))) {
            if (num(min) >= 60) return null
            val v = dms(d, min, "0", h)
            if (h == "N" || h == "S") lat = v else lon = v
        }
        if (lat != null && lon != null) LngLat(lon, lat).takeIf { it.isValid }?.let { return it }
    }
    return null
}
