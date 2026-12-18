package org.openwebmap.app.core.text

import org.openwebmap.app.core.geo.LngLat
import java.util.Locale
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToLong

/*
 * Plus codes (Open Location Code). Port of the web app's search/plusCode.ts, itself a port of
 * parts of Google's reference implementation (github.com/google/open-location-code), changed as
 * described there. Tested against that project's test data in apps/web/src/search/fixtures/plus-codes.
 *
 * The original's notice:
 *   Copyright 2014 Google Inc. All rights reserved.
 *   Licensed under the Apache License, Version 2.0 (the 'License'); you may not use this file
 *   except in compliance with the License. You may obtain a copy of the License at
 *   http://www.apache.org/licenses/LICENSE-2.0 (also in apps/web/src/search/fixtures/plus-codes/LICENSE).
 *   Unless required by applicable law or agreed to in writing, software distributed under the
 *   License is distributed on an 'AS IS' BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND,
 *   either express or implied. See the License for the specific language governing permissions
 *   and limitations under the License.
 */

private const val SEPARATOR = '+'
private const val SEPARATOR_POSITION = 8
private const val PADDING = '0'
private const val ALPHABET = "23456789CFGHJMPQRVWX"
private const val BASE = 20
private const val MAX_DIGITS = 15
private const val PAIR_LENGTH = 10
private const val GRID_LENGTH = MAX_DIGITS - PAIR_LENGTH
private const val GRID_COLUMNS = 4
private const val GRID_ROWS = 5
private const val PAIR_PRECISION = 8_000L // BASE³
private const val FINAL_LAT_PRECISION = PAIR_PRECISION * 3_125 // × GRID_ROWS⁵
private const val FINAL_LNG_PRECISION = PAIR_PRECISION * 1_024 // × GRID_COLUMNS⁵

/** The size in degrees of digit pairs 1 to 5. */
private val PAIR_RESOLUTIONS = doubleArrayOf(20.0, 1.0, 0.05, 0.0025, 0.000125)

/** The area a code stands for, in degrees, and how many digits it has. */
data class CodeArea(val south: Double, val west: Double, val north: Double, val east: Double, val length: Int) {
    val center get() = LngLat(min((west + east) / 2, 180.0), min((south + north) / 2, 90.0))
}

object PlusCode {
    fun isValid(code: String): Boolean {
        val sep = code.indexOf(SEPARATOR)
        if (sep == -1 || sep != code.lastIndexOf(SEPARATOR) || code.length == 1) return false
        if (sep > SEPARATOR_POSITION || sep % 2 == 1) return false
        val pad = code.indexOf(PADDING)
        if (pad > -1) {
            // padding only in full codes, not first, one even run of at most 6, nothing after "+"
            if (sep < SEPARATOR_POSITION || pad == 0) return false
            val runs = Regex("0+").findAll(code).toList()
            val run = runs.firstOrNull()?.value.orEmpty()
            if (runs.size > 1 || run.length % 2 == 1 || run.length > SEPARATOR_POSITION - 2) return false
            if (!code.endsWith(SEPARATOR)) return false
        }
        // one digit after "+" is not allowed
        if (code.length - sep - 1 == 1) return false
        return code.replaceFirst("+", "").replaceFirst(Regex("0+"), "").uppercase(Locale.ROOT).all { it in ALPHABET }
    }

    fun isShort(code: String) = isValid(code) && code.indexOf(SEPARATOR) < SEPARATOR_POSITION

    fun isFull(code: String): Boolean {
        if (!isValid(code) || isShort(code)) return false
        val up = code.uppercase(Locale.ROOT)
        // the first latitude digit can't go past 90°, the first longitude digit past 180°
        if (ALPHABET.indexOf(up[0]) * BASE >= 180) return false
        return up.length < 2 || ALPHABET.indexOf(up[1]) * BASE < 360
    }

    /**
     * `x` rounded down, but a hair below a whole number counts as that number: 40.6 × 25,000,000
     * is 1014999999.9999999 in floating point, and the cell is the one at 1015000000.
     */
    private fun floorExact(x: Double): Long {
        val r = x.roundToLong()
        return if (abs(x - r) < 1e-5) r else floor(x).toLong()
    }

    /** A spot in the integers the code is made of: 1/25,000,000° of latitude, 1/8,192,000° of longitude. */
    fun locationToIntegers(lat: Double, lng: Double): Pair<Long, Long> {
        val latInt = (floorExact(lat * FINAL_LAT_PRECISION) + 90 * FINAL_LAT_PRECISION).coerceIn(0, 180 * FINAL_LAT_PRECISION - 1)
        val lngRange = 360 * FINAL_LNG_PRECISION
        var lngInt = (floorExact(lng * FINAL_LNG_PRECISION) + 180 * FINAL_LNG_PRECISION) % lngRange
        if (lngInt < 0) lngInt += lngRange
        return latInt to lngInt
    }

    /** The code of a spot, 10 digits by default (2 to 15, even below 10). */
    fun encode(lat: Double, lng: Double, length: Int = PAIR_LENGTH): String {
        require(lat.isFinite() && lng.isFinite()) { "can't encode $lat,$lng" }
        val (latInt, lngInt) = locationToIntegers(lat, lng)
        return encodeIntegers(latInt, lngInt, length)
    }

    fun encodeIntegers(latitude: Long, longitude: Long, length: Int): String {
        val digits = min(MAX_DIGITS, length)
        require(digits >= 2 && (digits >= PAIR_LENGTH || digits % 2 == 0)) { "a plus code can't have $length digits" }
        var latInt = latitude
        var lngInt = longitude
        val code = CharArray(MAX_DIGITS + 1)
        code[SEPARATOR_POSITION] = SEPARATOR
        if (digits > PAIR_LENGTH) {
            for (i in GRID_LENGTH downTo 1) {
                code[SEPARATOR_POSITION + 2 + i] = ALPHABET[((latInt % GRID_ROWS) * GRID_COLUMNS + lngInt % GRID_COLUMNS).toInt()]
                latInt /= GRID_ROWS
                lngInt /= GRID_COLUMNS
            }
        } else {
            latInt /= 3_125
            lngInt /= 1_024
        }
        code[SEPARATOR_POSITION + 1] = ALPHABET[(latInt % BASE).toInt()]
        code[SEPARATOR_POSITION + 2] = ALPHABET[(lngInt % BASE).toInt()]
        latInt /= BASE
        lngInt /= BASE
        for (i in PAIR_LENGTH / 2 + 1 downTo 0 step 2) {
            code[i] = ALPHABET[(latInt % BASE).toInt()]
            code[i + 1] = ALPHABET[(lngInt % BASE).toInt()]
            latInt /= BASE
            lngInt /= BASE
        }
        if (digits >= SEPARATOR_POSITION) return String(code, 0, digits + 1)
        return String(code, 0, digits) + PADDING.toString().repeat(SEPARATOR_POSITION - digits) + SEPARATOR
    }

    /** The area of a full code. Throws for anything else. */
    fun decode(fullCode: String): CodeArea {
        require(isFull(fullCode)) { "not a full plus code: $fullCode" }
        val code = fullCode.replaceFirst("+", "").replace("0", "").uppercase(Locale.ROOT)
        var lat = -90.0 * PAIR_PRECISION
        var lng = -180.0 * PAIR_PRECISION
        var pv = BASE.toDouble().pow(PAIR_LENGTH / 2 - 1)
        val pairDigits = min(code.length, PAIR_LENGTH)
        for (i in 0 until pairDigits step 2) {
            lat += ALPHABET.indexOf(code[i]) * pv
            lng += ALPHABET.indexOf(code[i + 1]) * pv
            if (i < pairDigits - 2) pv /= BASE
        }
        var latSize = pv / PAIR_PRECISION
        var lngSize = pv / PAIR_PRECISION
        var gridLat = 0.0
        var gridLng = 0.0
        if (code.length > PAIR_LENGTH) {
            var rowPv = GRID_ROWS.toDouble().pow(GRID_LENGTH - 1)
            var colPv = GRID_COLUMNS.toDouble().pow(GRID_LENGTH - 1)
            val digits = min(code.length, MAX_DIGITS)
            for (i in PAIR_LENGTH until digits) {
                val v = ALPHABET.indexOf(code[i])
                gridLat += (v / GRID_COLUMNS) * rowPv
                gridLng += (v % GRID_COLUMNS) * colPv
                if (i < digits - 1) {
                    rowPv /= GRID_ROWS
                    colPv /= GRID_COLUMNS
                }
            }
            latSize = rowPv / FINAL_LAT_PRECISION
            lngSize = colPv / FINAL_LNG_PRECISION
        }
        val south = lat / PAIR_PRECISION + gridLat / FINAL_LAT_PRECISION
        val west = lng / PAIR_PRECISION + gridLng / FINAL_LNG_PRECISION
        return CodeArea(south, west, south + latSize, west + lngSize, min(code.length, MAX_DIGITS))
    }

    private fun clipLat(lat: Double) = lat.coerceIn(-90.0, 90.0)
    private fun normalizeLng(lng: Double) = ((lng + 180) % 360 + 360) % 360 - 180

    /** The full code a short code stands for: the one nearest to the reference spot. */
    fun recoverNearest(shortCode: String, refLat: Double, refLng: Double): String {
        if (!isShort(shortCode)) {
            require(isFull(shortCode)) { "not a plus code: $shortCode" }
            return shortCode.uppercase(Locale.ROOT)
        }
        val lat0 = clipLat(refLat)
        val lng0 = normalizeLng(refLng)
        val code = shortCode.uppercase(Locale.ROOT)
        val padding = SEPARATOR_POSITION - code.indexOf(SEPARATOR)
        // the size of the area the missing digits would name, and half of it
        val resolution = BASE.toDouble().pow(2 - padding / 2)
        val half = resolution / 2
        val area = decode(encode(lat0, lng0).take(padding) + code)
        var lat = area.center.lat
        var lng = area.center.lon
        // the nearest of the neighbouring areas with the same short code
        if (lat0 + half < lat && lat - resolution >= -90) lat -= resolution
        else if (lat0 - half > lat && lat + resolution <= 90) lat += resolution
        if (lng0 + half < lng) lng -= resolution
        else if (lng0 - half > lng) lng += resolution
        return encode(lat, lng, area.length)
    }

    /** A full code without the leading digits the reference spot makes clear, as far as it can. */
    fun shorten(fullCode: String, refLat: Double, refLng: Double): String {
        require(isFull(fullCode)) { "not a full plus code: $fullCode" }
        require(PADDING !in fullCode) { "can't shorten a padded code: $fullCode" }
        val code = fullCode.uppercase(Locale.ROOT)
        val area = decode(code)
        require(area.length >= 6) { "too short to shorten: $fullCode" }
        val range = max(abs(area.center.lat - clipLat(refLat)), abs(area.center.lon - normalizeLng(refLng)))
        for (i in PAIR_RESOLUTIONS.size - 2 downTo 1) {
            if (range < PAIR_RESOLUTIONS[i] * 0.3) return code.substring((i + 1) * 2)
        }
        return code
    }
}

/** A plus code standing alone in text: no letter, digit or "+" right before or after it. */
private val CODE_IN_TEXT = Regex("""(?:^|[^\p{L}\p{N}+])([23456789CFGHJMPQRVWX0]{2,8}\+[23456789CFGHJMPQRVWX]*)(?![\p{L}\p{N}+])""", RegexOption.IGNORE_CASE)

/** A plus code in text; `near`: the rest of the text, the town a short code is near ("" for a full one). */
data class FoundPlusCode(val code: String, val full: Boolean, val near: String = "")

/**
 * A plus code typed into the search box or found in shared text, as Google Maps and others
 * write them: a full code ("9F4MG9WG+3V", "9F4MG9WG+"), or a short one with the place it is
 * near ("G9WG+3V Berlin", "Berlin, G9WG+3V") or without (then near what the map shows). Short
 * codes need 4 digits before "+" here: "22+33" is more likely something else.
 */
fun findPlusCode(text: String): FoundPlusCode? {
    if (SEPARATOR !in text) return null
    val m = CODE_IN_TEXT.find(text) ?: return null
    val group = m.groups[1] ?: return null
    val code = group.value.uppercase(Locale.ROOT)
    if (PlusCode.isFull(code)) return FoundPlusCode(code, full = true)
    if (!PlusCode.isShort(code) || code.indexOf(SEPARATOR) < 4) return null
    val rest = text.substring(0, group.range.first) + " " + text.substring(group.range.last + 1)
    // what's left around the town: the code's brackets, quotes, commas. `\u00A0`: a no-break
    // space, which `\s` matches in JS and Android's ICU but not on the JVM of the unit tests
    // (and ICU has no `(?U)`)
    val near = rest.replace(Regex("""[(\[][\s\u00A0]*[)\]]"""), " ").replace(Regex("""[\s\u00A0]+"""), " ")
        .replace(Regex("""^[^\p{L}\p{N}(\[]+|[^\p{L}\p{N})\]]+$"""), "")
    // one letter is no town to look for ("9V5P+X3 A" while typing)
    return FoundPlusCode(code, full = false, near = if (near.length >= 2) near else "")
}

/** The middle of the spot a full code stands for, or of a short code near `ref`. */
fun plusCodeSpot(code: String, ref: LngLat? = null): LngLat? {
    if (PlusCode.isFull(code)) return PlusCode.decode(code).center
    if (ref == null || !PlusCode.isShort(code)) return null
    return PlusCode.decode(PlusCode.recoverNearest(code, ref.lat, ref.lon)).center
}

/** The 10-digit code (about 14 × 9 m here) shown on place cards. */
fun plusCodeOf(at: LngLat): String = PlusCode.encode(at.lat, at.lon)
