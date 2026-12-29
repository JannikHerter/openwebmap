package org.openwebmap.app.core.model

import org.openwebmap.app.core.api.ForecastMapHour
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.zip.Inflater
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.tan

/*
 * Reads the pictures of the wind and temperature map (packages/shared `WeatherMapResponse`): their
 * pixels' palette indices are the values. A port of the web app's weather/forecastMap.ts, tested
 * with the same cases (packages/shared/src/fixtures/forecast-map.json).
 */

/** `path`: its name in the server's addresses. */
enum class ForecastField(val path: String) { TEMPERATURE("temperature"), WIND("wind") }

/** A picture's palette indices, row by row from the north-west. */
class ForecastValues(val width: Int, val height: Int, private val indices: ByteArray) {
    /** 0: no data. */
    fun at(x: Int, y: Int): Int = indices[y * width + x].toInt() and 0xff
}

/** What an hour's files say: the field's values, and where the wind comes from. */
class HourValues(val field: ForecastField, val bounds: BBox, val values: ForecastValues, val direction: ForecastValues? = null)

/** A value at a place. Temperature in °C; wind in m/s, `from` in degrees (null: calm). */
data class ForecastValue(val value: Int, val from: Int? = null)

/** Larger than any of ours: a broken answer mustn't take the memory. */
private const val MAX_PIXELS = 4_000_000L

private const val IDAT = 0x49444154

/** Only our own PNGs: 8-bit palette, rows unfiltered. Null for anything else. */
fun readForecastValues(png: ByteArray): ForecastValues? {
    if (png.size < 33) return null
    val view = ByteBuffer.wrap(png)
    val width = view.getInt(16)
    val height = view.getInt(20)
    // depth 8, a palette, not interlaced
    if (view.getInt(0) != 0x89504e47.toInt() || view.getShort(24) != 0x0803.toShort() || png[28] != 0.toByte()) return null
    if (width <= 0 || height <= 0 || width.toLong() * height > MAX_PIXELS) return null
    val data = ByteArrayOutputStream(png.size)
    var at = 33
    while (at + 12 <= png.size) {
        val length = view.getInt(at)
        if (length < 0 || length > png.size - at - 12) return null
        if (view.getInt(at + 4) == IDAT) data.write(png, at + 8, length)
        at += 12 + length
    }
    val rows = inflate(data.toByteArray(), (width + 1) * height) ?: return null
    val indices = ByteArray(width * height)
    for (y in 0 until height) {
        // (a filtered row)
        if (rows[y * (width + 1)] != 0.toByte()) return null
        rows.copyInto(indices, y * width, y * (width + 1) + 1, (y + 1) * (width + 1))
    }
    return ForecastValues(width, height, indices)
}

/** `size` bytes of a zlib stream; null when it is broken or ends early. */
private fun inflate(zlib: ByteArray, size: Int): ByteArray? {
    val inflater = Inflater()
    return try {
        inflater.setInput(zlib)
        val out = ByteArray(size)
        var filled = 0
        while (filled < size) {
            val n = inflater.inflate(out, filled, size - filled)
            if (n == 0) return null
            filled += n
        }
        out
    } catch (_: java.util.zip.DataFormatException) {
        null
    } finally {
        inflater.end()
    }
}

private fun northing(lat: Double) = ln(tan(PI / 4 + lat * PI / 360))
private fun latOf(y: Double) = atan(exp(y)) * 360 / PI - 90

private fun HourValues.valueIn(x: Int, y: Int): ForecastValue? {
    if (x < 0 || y < 0 || x >= values.width || y >= values.height) return null
    val index = values.at(x, y)
    if (index == 0) return null
    if (field == ForecastField.TEMPERATURE) return ForecastValue(index - 100)
    val speed = index - 1
    if (direction == null || speed == 0) return ForecastValue(speed)
    // Each direction covers a square of 4 × 4 pixels. Only the last row can be short.
    val side = values.width.toDouble() / direction.width
    val row = (y / side).toInt()
    if (row >= direction.height) return ForecastValue(speed)
    val from = direction.at((x / side).toInt(), row)
    return ForecastValue(speed, if (from == 0) null else (from - 1) * 10)
}

/** The value at a place; null where the model has none. */
fun HourValues.valueAt(at: LngLat): ForecastValue? {
    val top = northing(bounds.north)
    val bottom = northing(bounds.south)
    return valueIn(
        floor((at.lon - bounds.west) / (bounds.east - bounds.west) * values.width).toInt(),
        floor((top - northing(at.lat)) / (top - bottom) * values.height).toInt(),
    )
}

/** Numbers on the map are at least this far apart (dp). */
private const val APART = 64.0

/**
 * The values to write on the map in a view: at the pixels of a grid that stays where it is while
 * the map moves, twice as fine with each zoom until every pixel has its number.
 */
fun HourValues.valuesIn(view: BBox, zoom: Double): List<Pair<LngLat, ForecastValue>> {
    val top = northing(bounds.north)
    val bottom = northing(bounds.south)
    val pixel = (bounds.east - bounds.west) / values.width
    val onScreen = 512 * 2.0.pow(zoom) / 360 * pixel
    val step = 1 shl max(0, ceil(log2(APART / onScreen)).toInt()).coerceAtMost(16)
    fun column(lon: Double) = (lon - bounds.west) / pixel / step
    fun row(lat: Double) = (top - northing(lat)) / (top - bottom) * values.height / step
    val columns = max(0, floor(column(view.west)).toInt())..floor(column(view.east)).toInt()
    val found = ArrayList<Pair<LngLat, ForecastValue>>()
    for (r in max(0, floor(row(view.north)).toInt())..floor(row(view.south)).toInt()) {
        val y = r * step + step / 2
        if (y >= values.height) break
        for (c in columns) {
            val x = c * step + step / 2
            if (x >= values.width) break
            val value = valueIn(x, y) ?: continue
            found += LngLat(bounds.west + (x + 0.5) * pixel, latOf(top - (y + 0.5) / values.height * (top - bottom))) to value
        }
    }
    return found
}

/** The hour shown: the chosen one by its time, also from a newer run, else the first. */
fun hourOf(hours: List<ForecastMapHour>, chosen: String?): ForecastMapHour? = hours.firstOrNull { it.time == chosen } ?: hours.firstOrNull()

/** A run is at most ten hours old when all is well: they come every six and take three to four. */
private const val FORECAST_OLD_MS = 14 * 3600_000L

/** The run is too old: said with the forecast, which is still shown. */
fun isOldRun(run: String, nowMs: Long): Boolean =
    runCatching { java.time.Instant.parse(run).toEpochMilli() }.getOrNull()?.let { nowMs - it > FORECAST_OLD_MS } ?: false
