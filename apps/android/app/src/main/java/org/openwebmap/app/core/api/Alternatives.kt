package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * Our own extra route alternatives: a port of the web app's directions/alternatives.ts (the
 * same spots, limits and comparison; AlternativesTest ports its tests). Valhalla answers a
 * request with `date_time` (live traffic) without alternates below 500 km, and where it computes
 * them, it only finds ways through the spots where its two searches meet (never Geisingen →
 * Reutlingen over the Holzelfinger Steige). We ask again with a spot of the best route excluded and keep the answers that are a
 * real choice. Pure functions; the requests are in Router.moreAlternatives.
 *
 * Bikes and walking (no `date_time`, so Valhalla's own alternates where it finds them) use the
 * same rules on a finer scale: a walk of 3 km has no kilometre of its own to give. Their
 * candidates also come from the same trip weighed another way (main roads or quiet ones,
 * footpaths or streets: [reweighed]).
 */

/** The limits that scale with how far one travels in a mode (web: alternatives.ts `SCALE`). */
private class Scale(
    /** Road of its own an alternative needs: this share of its length, within these bounds. */
    val ownShare: Double,
    val ownMinM: Double,
    val ownMaxM: Double,
    /** No spot closer than this to the start or destination (nor than a tenth of the route). */
    val endM: Double,
    /** A spot keeps this far from where a maneuver begins (a junction: it would close the side roads). */
    val junctionM: Double,
)

private fun scale(mode: TravelMode): Scale = when (mode) {
    TravelMode.CAR -> Scale(0.15, 1_000.0, 10_000.0, 1_000.0, 60.0)
    // 15 % again, but half a kilometre is another way through town on a bike
    TravelMode.BIKE -> Scale(0.15, 500.0, 10_000.0, 500.0, 30.0)
    // a fifth of the walk (one parallel street for a block is no choice), at least 300 m
    TravelMode.WALK -> Scale(0.2, 300.0, 2_000.0, 200.0, 20.0)
}

/** A spot for Valhalla's `exclude_locations`, in the route's direction. */
data class ExcludedSpot(val lon: Double, val lat: Double, val heading: Int? = null, val headingTolerance: Int? = null)

/** At most this many routes in the list, Valhalla's own and ours (Valhalla: 1 + 2 alternates). */
const val MAX_ROUTES = 3

/** A partial motorway match makes the times incomparable, even for distance ties (web: routeChoices). */
fun List<Route>.fastestRouteIndex(): Int? =
    if (any { it.speedIncomplete }) null else indices.minWith(compareBy({ this[it].timeS }, { this[it].lengthM }))

fun List<Route>.shortestRouteIndex(): Int =
    if (any { it.speedIncomplete }) indices.minBy { this[it].lengthM }
    else indices.minWith(compareBy({ this[it].lengthM }, { this[it].timeS }))

/** Navigation protects a manual choice even without comparable times. In that case use
 * the chosen time itself as the baseline, so no time gap is inferred. */
fun List<Route>.alternativeBaselineS(selected: Int): Double? {
    val fastest = if (this[selected].mode == TravelMode.CAR) fastestRouteIndex() else 0
    return if (selected == (fastest ?: 0)) null else this[fastest ?: selected].timeS
}

/** Two route shapes this close run on the same road (both come from the same edges). */
private const val SAME_ROAD_M = 20.0

/** A stretch of its own shorter than this is no other road (a slip road, a lane drawn apart). */
private const val MIN_RUN_M = 150.0

/**
 * Slowest alternative still offered: Valhalla's stretch limit (25 % longer), with a little
 * more on short trips, where 25 % is a minute or two.
 */
fun maxAlternativeTimeS(fastestS: Double): Double = max(fastestS * 1.25, fastestS + 120)

/**
 * How much road of its own an alternative needs next to each route already listed. By car
 * 15 % of its length, at least 1 km, and never more than 10 km; by bike at least 500 m; on foot
 * a fifth, 300 m to 2 km.
 */
fun minOwnM(lengthM: Double, mode: TravelMode = TravelMode.CAR): Double {
    val s = scale(mode)
    return max(s.ownMinM, min(lengthM * s.ownShare, s.ownMaxM))
}

/** A detour may take at most this many times the time of the stretch it replaces (Valhalla: 2). */
private const val MAX_LOCAL_STRETCH = 2.0

/**
 * A stretch shorter than MIN_RUN_M may take this much longer still: where two shapes of one
 * road lie apart for a few metres (a junction drawn differently), both times are a few
 * seconds and their ratio is noise. A short exit-and-rejoin takes longer than that.
 */
private const val SHORT_STRETCH_SLACK_S = 20.0

/** Cumulative metres and seconds at each shape point (time spread over each maneuver's length). */
class Timeline(val metres: DoubleArray, val seconds: DoubleArray)

fun timeline(route: Route): Timeline {
    val shape = route.shape
    val metres = cumulative(shape)
    val seconds = DoubleArray(shape.size) { Double.NaN }
    if (shape.isNotEmpty()) seconds[0] = 0.0
    for (m in route.maneuvers) {
        val b = m.beginShapeIndex.coerceIn(0, max(0, shape.size - 1))
        val e = m.endShapeIndex.coerceIn(b, max(b, shape.size - 1))
        val t0 = seconds[b].takeUnless { it.isNaN() } ?: 0.0
        val len = metres[e] - metres[b]
        for (i in b + 1..e) {
            val f = if (len > 0) (metres[i] - metres[b]) / len else (i - b).toDouble() / (e - b)
            seconds[i] = t0 + m.timeS * f
        }
    }
    // shape points no maneuver covers (shouldn't happen): carry the time on
    for (i in 1 until seconds.size) if (seconds[i].isNaN()) seconds[i] = seconds[i - 1]
    return Timeline(metres, seconds)
}

/** Linear interpolation of `values` at `x` on the ascending `xs`. */
private fun interpolate(xs: DoubleArray, values: DoubleArray, x: Double): Double {
    if (xs.isEmpty()) return 0.0
    if (x <= xs[0]) return values[0]
    var lo = 0
    var hi = xs.size - 1
    if (x >= xs[hi]) return values[hi]
    while (hi - lo > 1) {
        val mid = (lo + hi) ushr 1
        if (xs[mid] <= x) lo = mid else hi = mid
    }
    val f = if (xs[hi] > xs[lo]) (x - xs[lo]) / (xs[hi] - xs[lo]) else 0.0
    return values[lo] + (values[hi] - values[lo]) * f
}

private const val KY = 110_540.0
private fun kx(lat: Double) = 111_320 * cos(lat * PI / 180)

/** Grid cell of the route index, in metres (larger than SAME_ROAD_M: neighbours suffice). */
private const val CELL_M = 250.0

/** A point of a route near another point: how far from it, and how far along the route. */
class OnRoute(val distanceM: Double, val alongM: Double)

/**
 * Longest straight piece of the route index. A segment runs straight in longitude and latitude
 * (`samples`, `pointAt`), but the index is flat, each point scaled by its own latitude: there
 * the same segment is a curve. A ferry's 200 km lie a kilometre beside the straight line
 * between their ends, 2 km some centimetres.
 */
private const val MAX_PIECE_M = 2_000.0

/** The shape with its long segments cut into pieces, and the metres along it at each point. */
private fun inPieces(shape: List<LngLat>, metres: DoubleArray): Pair<List<LngLat>, DoubleArray> {
    if ((1 until shape.size).none { metres[it] - metres[it - 1] > MAX_PIECE_M }) return shape to metres
    val points = ArrayList<LngLat>(shape.size * 2)
    val along = ArrayList<Double>(shape.size * 2)
    points += shape[0]
    along += metres[0]
    for (i in 1 until shape.size) {
        val a = shape[i - 1]
        val b = shape[i]
        val m0 = metres[i - 1]
        val m1 = metres[i]
        val n = ceil((m1 - m0) / MAX_PIECE_M).toInt()
        for (k in 1 until n) {
            val f = k.toDouble() / n
            points += LngLat(a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f)
            along += m0 + (m1 - m0) * f
        }
        points += b
        along += m1
    }
    return points to along.toDoubleArray()
}

/**
 * Nearest-point lookups on a long route shape: a grid of its segments, so comparing two
 * 800 km routes doesn't snap every sample against every segment.
 */
class RouteIndex(shape: List<LngLat>, metres: DoubleArray) {
    private val pieces = inPieces(shape, metres)
    private val along = pieces.second
    private val xs = pieces.first.let { p -> DoubleArray(p.size) { p[it].lon * kx(p[it].lat) } }
    private val ys = pieces.first.let { p -> DoubleArray(p.size) { p[it].lat * KY } }
    private val cells = HashMap<Long, MutableList<Int>>()

    private fun key(cx: Long, cy: Long) = cx * 1_000_000 + cy

    /** Where the line from point `w` east to point `e` is at `x`, or its nearer end. */
    private fun yAt(x: Double, w: Int, e: Int): Double = when {
        x <= xs[w] -> ys[w]
        x >= xs[e] -> ys[e]
        else -> ys[w] + (ys[e] - ys[w]) * (x - xs[w]) / (xs[e] - xs[w])
    }

    init {
        for (i in 0 until xs.size - 1) {
            val x0 = floor(min(xs[i], xs[i + 1]) / CELL_M).toLong()
            val x1 = floor(max(xs[i], xs[i + 1]) / CELL_M).toLong()
            val slanted = floor(ys[i] / CELL_M) != floor(ys[i + 1] / CELL_M) && x1 > x0
            // Of the box around it only the cells the line runs through: around a ferry of 180 km
            // it has half a million. West to east, so a road driven back gets the same ones.
            val w = if (xs[i] <= xs[i + 1]) i else i + 1
            val e = if (w == i) i + 1 else i
            for (cx in x0..x1) {
                val from = if (slanted) yAt(cx * CELL_M, w, e) else ys[i]
                val to = if (slanted) yAt((cx + 1) * CELL_M, w, e) else ys[i + 1]
                val bottom = floor(min(from, to) / CELL_M).toLong()
                val top = floor(max(from, to) / CELL_M).toLong()
                for (cy in bottom..top) cells.getOrPut(key(cx, cy)) { ArrayList() }.add(i)
            }
        }
    }

    /** The nearest point within `maxM`: its distance and how far along the route it is. */
    fun nearest(p: LngLat, maxM: Double = SAME_ROAD_M): OnRoute? {
        val px = p.lon * kx(p.lat)
        val py = p.lat * KY
        val cx = floor(px / CELL_M).toLong()
        val cy = floor(py / CELL_M).toLong()
        var bestDistance = Double.POSITIVE_INFINITY
        var bestAlong = 0.0
        val radius = maxM + 1e-6 // keep the exact boundary check below, even with rounding
        val west = px - radius
        val east = px + radius
        val south = py - radius
        val north = py + radius
        for (dx in -1L..1L) for (dy in -1L..1L) {
            val cell = cells[key(cx + dx, cy + dy)] ?: continue
            for (k in cell.indices) {
                val i = cell[k]
                // Most segments of a neighbouring cell are outside the 20 m search.
                // A segment in two cells can be tested twice. The strict improvement
                // below keeps the first hit without a set of boxed indices per sample.
                if ((xs[i] < west && xs[i + 1] < west) || (xs[i] > east && xs[i + 1] > east) ||
                    (ys[i] < south && ys[i + 1] < south) || (ys[i] > north && ys[i + 1] > north)
                ) continue
                val vx = xs[i + 1] - xs[i]
                val vy = ys[i + 1] - ys[i]
                val len2 = vx * vx + vy * vy
                val t = if (len2 == 0.0) 0.0 else (((px - xs[i]) * vx + (py - ys[i]) * vy) / len2).coerceIn(0.0, 1.0)
                val d = hypot(xs[i] + vx * t - px, ys[i] + vy * t - py)
                if (d > maxM || d >= bestDistance) continue
                bestDistance = d
                bestAlong = along[i] + (along[i + 1] - along[i]) * t
                if (d == 0.0) return OnRoute(d, bestAlong)
            }
        }
        return if (bestDistance.isFinite()) OnRoute(bestDistance, bestAlong) else null
    }
}

private class Sample(val p: LngLat, val alongM: Double)

/**
 * A point every `stepM` metres along a line, and every point of the line itself and the
 * middle of each of its segments (a short stretch apart between two of the regular points
 * has its corners there, and its ramps' direction in their middle), in order.
 */
private fun samples(shape: List<LngLat>, metres: DoubleArray, stepM: Double): List<Sample> {
    val out = ArrayList<Sample>(shape.size * 2)
    val total = metres.lastOrNull() ?: 0.0
    var i = 0
    var at = 0.0
    while (at < total) {
        while (i < shape.size - 2 && metres[i + 1] < at) i++
        val a = shape[i]
        val b = shape.getOrElse(i + 1) { a }
        val seg = metres.getOrElse(i + 1) { metres[i] } - metres[i]
        val f = if (seg > 0) (at - metres[i]) / seg else 0.0
        out += Sample(LngLat(a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f), at)
        at += stepM
    }
    for (k in 1 until shape.size) {
        val a = shape[k - 1]
        val b = shape[k]
        if (metres[k] > metres[k - 1]) {
            out += Sample(LngLat((a.lon + b.lon) / 2, (a.lat + b.lat) / 2), (metres[k - 1] + metres[k]) / 2)
        }
        out += Sample(b, metres[k])
    }
    out.sortBy { it.alongM }
    return out
}

/** A stretch where a route leaves another and comes back to it. */
data class Detour(
    /** Metres along the route where it leaves the other one, and where it is back. */
    val fromM: Double,
    val toM: Double,
    /** Seconds the route takes from there to there. */
    val timeS: Double,
    /** Seconds the other route takes between the same two points. */
    val replacedS: Double,
    /** Metres of road the route has of its own here. */
    val ownM: Double,
    /**
     * The stretches apart it was joined from (with only a few metres of the other route
     * between them), when more than one: each must pass the detour check as well.
     */
    val parts: List<Detour> = emptyList(),
)

data class Comparison(
    /** Metres of the route that don't run along the other one. */
    val ownM: Double,
    val detours: List<Detour>,
)

/** Precomputed lookups of a route, so it is compared with several others cheaply. */
class Prepared(val route: Route) {
    private val line = timeline(route)
    val metres: DoubleArray get() = line.metres
    val seconds: DoubleArray get() = line.seconds
    // A rejected candidate is never used as the route to look up other points on.
    val index by lazy { RouteIndex(route.shape, line.metres) }
}

/** Sample spacing (besides the shape's own points): below MIN_RUN_M. */
private const val STEP_M = 100.0

/** The points where two routes part and meet again are found to this precision. */
private const val EDGE_M = 5.0

/** Stretches apart with less than this of `other` between them are one. */
private const val JOIN_M = 30.0

/**
 * On the same road, two routes run the same way: a road across it, or the same road driven
 * back (a turn round and back), is not shared.
 */
private const val SAME_WAY_DEG = 10.0

/** Whether the headings over 20 m are the same, within SAME_WAY_DEG. */
private fun sameWay(a: Prepared, atA: Double, b: Prepared, atB: Double): Boolean {
    val a0 = pointAt(a, atA - 10)
    val a1 = pointAt(a, atA + 10)
    val b0 = pointAt(b, atB - 10)
    val b1 = pointAt(b, atB + 10)
    // On the same road, the shapes often share the very same edges.
    if (a0 == b0 && a1 == b1) return true
    val d = abs(bearingDeg(a0, a1) - bearingDeg(b0, b1)) % 360
    return min(d, 360 - d) <= SAME_WAY_DEG
}

/** The point `at` metres along a route. */
private fun pointAt(route: Prepared, at: Double): LngLat {
    val shape = route.route.shape
    val metres = route.metres
    var lo = 0
    var hi = shape.size - 1
    while (hi - lo > 1) {
        val mid = (lo + hi) / 2
        if (metres[mid] <= at) lo = mid else hi = mid
    }
    val a = shape[lo]
    val b = shape.getOrElse(hi) { a }
    val seg = metres.getOrElse(hi) { metres[lo] } - metres[lo]
    val f = if (seg > 0) ((at - metres[lo]) / seg).coerceIn(0.0, 1.0) else 0.0
    return LngLat(a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f)
}

/**
 * Where `candidate` runs on roads of its own, apart from `other`: each stretch with the time
 * it takes and the time `other` takes between the points where the two part and meet again
 * (found between the samples to a few metres, so neither length nor time takes in shared road).
 */
fun compare(candidate: Prepared, other: Prepared): Comparison {
    val total = candidate.metres.lastOrNull() ?: 0.0
    val index = other.index
    /**
     * Where the candidate `at` metres along it is on `other`: close to it and going the same
     * way (not across it at a bridge or a shallow angle, not back along it).
     */
    fun onOther(p: LngLat, at: Double) = index.nearest(p)?.takeIf {
        sameWay(candidate, at, other, it.alongM)
    }
    val points = samples(candidate.route.shape, candidate.metres, STEP_M)
    val shared = BooleanArray(points.size) { i -> onOther(points[i].p, points[i].alongM) != null }
    val otherTotal = other.metres.lastOrNull() ?: 0.0

    /** The last point on `other` between `onM` (on it) and `offM` (off it), along candidate. */
    fun edge(onM: Double, offM: Double): Pair<Double, Double> {
        var on = onM
        var off = offM
        var at = onOther(pointAt(candidate, onM), onM)
        while (abs(off - on) > EDGE_M) {
            val mid = (on + off) / 2
            val hit = onOther(pointAt(candidate, mid), mid)
            if (hit != null) {
                on = mid
                at = hit
            } else {
                off = mid
            }
        }
        return on to (at?.alongM ?: 0.0)
    }
    // the stretches apart: where the candidate parts from `other` and where it is back, as
    // (metres along it, metres along `other`)
    val stretches = ArrayList<Pair<Pair<Double, Double>, Pair<Double, Double>>>()
    // the pieces each stretch was joined from
    val pieces = ArrayList<List<Pair<Pair<Double, Double>, Pair<Double, Double>>>>()
    var i = 0
    while (i < points.size) {
        if (shared[i]) {
            i++
            continue
        }
        var j = i
        while (j + 1 < points.size && !shared[j + 1]) j++
        val before = points.getOrNull(i - 1)
        val after = points.getOrNull(j + 1)
        // both routes start and end at the same place: off at an end = parting from the end
        val from = if (before != null) edge(before.alongM, points[i].alongM) else 0.0 to 0.0
        val to = if (after != null) edge(after.alongM, points[j].alongM) else total to otherTotal
        val last = stretches.lastOrNull()
        // back on `other` for a few metres only (the tip of a shallow loop, where the direction
        // over 20 m evens out): one stretch, but each piece is checked too: a genuine rejoin
        // there must not hide a short loop after a good stretch apart in the good stretch's time
        if (last != null && from.first - last.second.first < JOIN_M) {
            stretches[stretches.size - 1] = last.first to to
            pieces[pieces.size - 1] = pieces.last() + listOf(from to to)
        } else {
            stretches += from to to
            pieces += listOf(listOf(from to to))
        }
        i = j + 1
    }
    fun detour(from: Pair<Double, Double>, to: Pair<Double, Double>): Detour {
        val (fromM, otherFromM) = from
        val (toM, otherToM) = to
        return Detour(
            fromM = fromM,
            toM = toM,
            ownM = max(0.0, toM - fromM),
            timeS = interpolate(candidate.metres, candidate.seconds, toM) - interpolate(candidate.metres, candidate.seconds, fromM),
            replacedS = interpolate(other.metres, other.seconds, otherToM) - interpolate(other.metres, other.seconds, otherFromM),
        )
    }
    val detours = ArrayList<Detour>()
    var ownM = 0.0
    for ((k, stretch) in stretches.withIndex()) {
        val d = detour(stretch.first, stretch.second)
        // every stretch apart counts for the detour check, only longer ones as road of its own
        if (d.ownM >= MIN_RUN_M) ownM += d.ownM
        if (d.ownM <= 0) continue
        val parts = pieces[k].takeIf { it.size > 1 }?.map { (f, t) -> detour(f, t) }?.filter { it.ownM > 0 }.orEmpty()
        detours += d.copy(parts = parts)
    }
    return Comparison(ownM, detours)
}

/** Why a candidate isn't offered. */
enum class Rejection { ELSEWHERE, SLOW, DETOUR, SIMILAR }

/**
 * Why a candidate is no alternative to offer next to the routes already listed (the router's
 * best first), or null: it is one. From and to where the best goes (with a spot excluded the router
 * may move an end to another road), not much slower than the quickest, each stretch apart from
 * the best at most twice the time of the stretch it replaces (no loop round the excluded spot,
 * no leaving the motorway at one exit to rejoin it at the same one), and enough road of its
 * own next to every listed route.
 */
fun rejection(candidate: Prepared, listed: List<Prepared>, mode: TravelMode = TravelMode.CAR): Rejection? {
    val best = listed.firstOrNull() ?: return null
    fun apart(a: LngLat?, b: LngLat?) = a != null && b != null && distanceM(a, b) >= CUT_OFF_M
    val (shape, bestShape) = candidate.route.shape to best.route.shape
    if (apart(shape.firstOrNull(), bestShape.firstOrNull()) || apart(shape.lastOrNull(), bestShape.lastOrNull())) return Rejection.ELSEWHERE
    // the router ranks by cost: another listed route can be quicker than its first
    val quickestS = listed.minOf { it.route.timeS }
    if (candidate.route.timeS > maxAlternativeTimeS(quickestS)) return Rejection.SLOW
    val vsBest = compare(candidate, best)
    // parting and meeting at the same spot (replacedS ~ 0) is a loop
    val loop = vsBest.detours.flatMap { listOf(it) + it.parts }.any {
        val slack = if (it.ownM < MIN_RUN_M) SHORT_STRETCH_SLACK_S else 0.0
        it.timeS > MAX_LOCAL_STRETCH * max(it.replacedS, 0.0) + slack
    }
    if (loop) return Rejection.DETOUR
    val need = minOwnM(candidate.route.lengthM, mode)
    listed.forEachIndexed { i, other ->
        val own = if (i == 0) vsBest.ownM else compare(candidate, other).ownM
        if (own < need) return Rejection.SIMILAR
    }
    return null
}

/**
 * The candidates to add, in the order of their time, until the list holds MAX_ROUTES.
 * `listed`: the routes Valhalla gave, its best first.
 */
fun pickAlternatives(listed: List<Route>, candidates: List<Route>, mode: TravelMode = TravelMode.CAR): List<Route> {
    val kept = listed.map(::Prepared).toMutableList()
    val out = ArrayList<Route>()
    for (candidate in candidates.sortedBy { it.timeS }) {
        if (kept.size >= MAX_ROUTES) break
        val prepared = Prepared(candidate)
        if (rejection(prepared, kept, mode) != null) continue
        kept += prepared
        out += candidate
    }
    return out
}

/**
 * The same trip weighed another way, for bike and walking alternatives Valhalla didn't give
 * (Router.moreAlternatives; web: alternatives.ts `reweighed`): by bike along main roads (often
 * the quickest, "via B1" from Berlin to Potsdam) and on quiet ways only; on foot along
 * footpaths or sidewalks more strongly. Merged over the costing options of the bike or walk
 * chosen. Their times are comparable: these weigh the cost of a way, not the speed on it.
 */
fun reweighed(mode: TravelMode): List<Map<String, Double>> = when (mode) {
    TravelMode.BIKE -> listOf(mapOf("use_roads" to 1.0), mapOf("use_roads" to 0.0))
    TravelMode.WALK -> listOf(
        mapOf("walkway_factor" to 0.6, "sidewalk_factor" to 0.6, "alley_factor" to 3.0),
        mapOf("sidewalk_factor" to 0.6),
    )
    TravelMode.CAR -> emptyList()
}

/** Valhalla maneuver types on motorway-like roads where a spot would make a silly detour. */
private val RAMP = setOf(17, 18, 19, 20, 21, 22, 23, 24, 25, 37, 38)

/**
 * Entering a roundabout, a ferry: no spot there (it would close the whole roundabout, or the
 * ferry). The maneuver out of one goes on along the road after it: a spot may lie there.
 */
private val NO_SPOT = setOf(26, 28)

/** The spots we try, as fractions of the route's length. */
private val TARGETS = listOf(0.5, 0.3, 0.7)

private class Stretch(val from: Double, val to: Double, val motorway: Boolean)

/**
 * Spots of the best route to exclude, one per request: around the middle, a third and two
 * thirds in. A spot is moved to the nearest stretch that isn't motorway (closing a motorway
 * makes the router leave it at one exit and rejoin it at the next: no alternative) and isn't
 * at a junction (a spot there closes the crossing roads too); a route that is motorway all the
 * way gets spots on it anyway. Spots closer to each other than 15 % of the route are one.
 * Bikes and walks keep closer to the ends and to junctions.
 */
fun exclusionSpots(route: Route, max: Int = TARGETS.size, mode: TravelMode = TravelMode.CAR): List<ExcludedSpot> {
    val scale = scale(mode)
    val shape = route.shape
    if (shape.size < 2) return emptyList()
    val metres = cumulative(shape)
    val total = metres.last()
    // not near the start or destination: there the router has few other ways
    val lo = max(total * 0.1, scale.endM)
    val hi = min(total * 0.9, total - scale.endM)
    if (hi <= lo) return emptyList()
    val stretches = route.maneuvers.mapNotNull { m ->
        if (m.type in NO_SPOT) return@mapNotNull null
        val from = max(lo, metres.getOrElse(m.beginShapeIndex) { 0.0 } + scale.junctionM)
        val to = min(hi, metres.getOrElse(m.endShapeIndex) { 0.0 } - scale.junctionM)
        if (to <= from) null else Stretch(from, to, m.highway || m.type in RAMP)
    }
    val picked = ArrayList<Double>()
    for (f in TARGETS) {
        if (picked.size >= max) break
        val target = total * f
        fun nearest(motorway: Boolean): Double? {
            var best: Double? = null
            for (s in stretches) {
                if (s.motorway != motorway) continue
                val at = target.coerceIn(s.from, s.to)
                if (best == null || abs(at - target) < abs(best - target)) best = at
            }
            return best
        }
        // an ordinary road within a fifth of the route, else the motorway at the target
        val road = nearest(false)
        val at = (if (road != null && abs(road - target) <= total * 0.2) road else nearest(true) ?: road) ?: continue
        if (picked.any { abs(it - at) < total * 0.15 }) continue
        picked += at
    }
    return picked.map { spotAt(shape, metres, it) }
}

/** The point `at` metres along the shape, with the direction of travel there. */
private fun spotAt(shape: List<LngLat>, metres: DoubleArray, at: Double): ExcludedSpot {
    var i = 0
    while (i < shape.size - 2 && metres[i + 1] < at) i++
    val a = shape[i]
    val b = shape.getOrElse(i + 1) { a }
    val seg = metres.getOrElse(i + 1) { metres[i] } - metres[i]
    val f = if (seg > 0) (at - metres[i]) / seg else 0.0
    return ExcludedSpot(
        lon = Math.round((a.lon + (b.lon - a.lon) * f) * 1e6) / 1e6,
        lat = Math.round((a.lat + (b.lat - a.lat) * f) * 1e6) / 1e6,
        // only our carriageway: on a dual carriageway the other one may be nearer the point
        heading = bearingDeg(a, b).roundToInt(),
        headingTolerance = 45,
    )
}
