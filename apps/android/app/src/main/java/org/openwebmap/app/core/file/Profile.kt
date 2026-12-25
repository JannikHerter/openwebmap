package org.openwebmap.app.core.file

import org.openwebmap.app.core.api.climb
import org.openwebmap.app.core.api.smoothHeights
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.importer.Line
import org.openwebmap.app.core.importer.Shape
import org.openwebmap.app.core.importer.near
import org.openwebmap.app.core.model.ElevationProfile
import kotlin.math.ceil

/*
 * Length, climb and height profile of a track in a file. The heights are the file's own or those of
 * our terrain (Heights.kt), counted the same way as a route's. A port of the web app's
 * file/profile.ts (and of `boundsOf` in file/openFile.ts).
 */

/** As far apart as the samples of a route's profile. */
private const val STEP_M = 30.0

/** More samples than this only cost time: from 600 km on they are further apart. */
const val MAX_SAMPLES = 20_000

/** So many points of a profile are drawn: a phone has fewer pixels for it. */
const val MAX_DRAWN = 600

/** A track's length, without the way across its gaps. */
fun lengthM(lines: List<Line>): Double = lines.sumOf { lineLength(it.points) }

/**
 * Points at even distances along a track. `distancesM`: how far along the track each is; a gap adds
 * nothing. `heightsM`: the file's heights there, if it has them (NaN where it doesn't say).
 * `starts`: where in `points` each line begins.
 */
class Samples(val points: List<LngLat>, val distancesM: DoubleArray, val heightsM: DoubleArray?, val starts: List<Int>)

fun sample(lines: List<Line>): Samples {
    val step = maxOf(STEP_M, lengthM(lines) / MAX_SAMPLES)
    val points = ArrayList<LngLat>()
    val distances = ArrayList<Double>()
    val heights = ArrayList<Double>()
    val starts = ArrayList<Int>()
    var offset = 0.0
    for (line in lines) {
        val known = line.heights?.let(::withoutGaps)
        starts += points.size
        fun add(at: LngLat, along: Double, height: Double) {
            points += at
            distances += offset + along
            heights += height
        }
        var along = 0.0
        var next = step
        for ((i, b) in line.points.withIndex()) {
            val to = known?.get(i) ?: Double.NaN
            if (i == 0) {
                add(b, 0.0, to)
                continue
            }
            val a = line.points[i - 1]
            val from = known?.get(i - 1) ?: Double.NaN
            val d = distanceM(a, b)
            while (next < along + d) {
                val f = (next - along) / d
                add(LngLat(a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f), next, from + (to - from) * f)
                next += step
            }
            along += d
            if (i == line.points.lastIndex && along > 0) add(b, along, to)
        }
        offset += along
    }
    return Samples(points, distances.toDoubleArray(), if (lines.any { it.heights != null }) heights.toDoubleArray() else null, starts)
}

/** A profile, the place of each of its samples, and at which of them a line begins. */
class TrackProfile(val profile: ElevationProfile, val points: List<LngLat>, val starts: List<Int>)

/**
 * The profile with these heights (one a sample); null when too many are missing to say anything, or
 * for a track without a length.
 */
fun profileOf(samples: Samples, heights: DoubleArray): TrackProfile? {
    if (samples.points.size < 2 || samples.distancesM.last() <= 0) return null
    if (heights.count { !it.isNaN() } < heights.size * 0.9) return null
    val full = withoutGaps(heights)
    // What lies between two lines was not walked: each goes on at the height where the one before it
    // ended. (Counted one by one, a watch that pauses at every stop would lose each short climb.)
    val breaks = samples.starts.toHashSet()
    var jump = 0.0
    val walked = full.mapIndexed { i, h ->
        if (i > 0 && i in breaks) jump += h - full[i - 1]
        h - jump
    }
    val (ascent, descent) = climb(smoothHeights(walked), 5.0)
    val drawn = drawnOf(full)
    return TrackProfile(
        ElevationProfile(drawn.map { samples.distancesM[it] }, drawn.map { full[it] }, ascent, descent),
        drawn.map { samples.points[it] },
        firstDrawn(drawn, samples.starts),
    )
}

/** Which samples are drawn: of every so many the lowest and the highest, so no summit is lost. */
private fun drawnOf(heights: DoubleArray): List<Int> {
    if (heights.size <= MAX_DRAWN) return heights.indices.toList()
    val part = ceil(heights.size / (MAX_DRAWN / 2 - 1.0)).toInt()
    val drawn = linkedSetOf(0)
    for (from in heights.indices step part) {
        val within = from until minOf(from + part, heights.size)
        val low = within.minBy { heights[it] }
        val high = within.maxBy { heights[it] }
        drawn += minOf(low, high)
        drawn += maxOf(low, high)
    }
    drawn += heights.lastIndex
    return drawn.toList()
}

/** The first drawn sample of each line, each once. */
private fun firstDrawn(drawn: List<Int>, starts: List<Int>): List<Int> {
    val first = ArrayList<Int>()
    var d = 0
    for (start in starts) {
        while (d < drawn.size && drawn[d] < start) d++
        if (d < drawn.size && first.lastOrNull() != d) first += d
    }
    return first
}

/** Missing heights (NaN) evenly between the ones around them. */
private fun withoutGaps(heights: DoubleArray): DoubleArray {
    val full = heights.copyOf()
    var last = -1
    for (i in 0..full.size) {
        if (i < full.size && full[i].isNaN()) continue
        val from = full.getOrNull(last) ?: full.getOrNull(i) ?: break
        val to = full.getOrNull(i) ?: from
        for (k in last + 1 until i) full[k] = from + (to - from) * (k - last) / (i - last)
        last = i
    }
    return full
}

/** What lies on the map of these. East of 180° across that line. */
fun boundsOf(shapes: List<Shape>, points: List<LngLat> = emptyList()): BBox? {
    var box: BBox? = null
    fun add(line: List<LngLat>) {
        val first = line.firstOrNull() ?: return
        val now = box
        // (another track may lie on the other side of the 180° line)
        val shift = if (now != null) near(first.lon, (now.west + now.east) / 2) - first.lon else 0.0
        box = BBox(
            west = minOf(now?.west ?: first.lon, line.minOf { it.lon } + shift),
            south = minOf(now?.south ?: first.lat, line.minOf { it.lat }),
            east = maxOf(now?.east ?: first.lon, line.maxOf { it.lon } + shift),
            north = maxOf(now?.north ?: first.lat, line.maxOf { it.lat }),
        )
    }
    for (shape in shapes) {
        shape.lines.forEach { add(it.points) }
        shape.areas.forEach { rings -> rings.firstOrNull()?.let(::add) }
    }
    points.forEach { add(listOf(it)) }
    return box
}
