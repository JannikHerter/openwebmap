package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.firstSegment
import org.openwebmap.app.core.model.Place
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * Charging stops for an electric car on a long trip: a port of the web app's directions/ev.ts.
 * A simple plan (no consumption model, no state of charge): leave fully charged, stop at a
 * fast CCS charger before the range runs out.
 */

/** A charger to stop at, and where it lies along the route. */
data class ChargingStop(val location: ChargeLocation, val alongM: Double, val powerKw: Double) {
    fun waypoint(fallbackName: String, minutes: Int = 0) = Place(
        id = location.id,
        name = location.name ?: location.operator ?: fallbackName,
        lngLat = location.at,
        category = "amenity=charging_station",
        address = location.address,
        plannedChargingMinutes = minutes,
    )
}

/** Fast charging: what a long trip needs. */
private const val MIN_POWER_KW = 50.0

/** Arrive with some range left, and don't stop for the last few kilometres. */
const val EV_USABLE = 0.8
private const val MAX_DETOUR_M = 1500.0
/** Leave room below the service's 300 km limit for the last segment. */
private const val PIECE_M = 250_000.0

private fun fastCcs(c: ChargeConnectors) = c.dc && c.plug == "ccs" && c.powerKw >= MIN_POWER_KW

/** The fastest CCS charging point: the plug every electric car sold in Europe takes. */
fun fastestPower(loc: ChargeLocation): Double = loc.connectors.filter(::fastCcs).maxOfOrNull { it.powerKw }?.coerceAtLeast(0.0) ?: 0.0

/** Every fast CCS point reported as taken (live feeds): a last resort. */
private fun allTaken(loc: ChargeLocation): Boolean {
    val fast = loc.connectors.filter(::fastCcs)
    return fast.isNotEmpty() && fast.all { it.available == 0 }
}

/** The charging API didn't answer for a stretch of the route (not: no charger there). */
class ChargersUnavailableException : Exception("chargers unavailable")

/** Battery use for the time estimate (kWh per km, a mid-size car on a motorway). */
private const val KWH_PER_KM = 0.2

/**
 * About how long each stop takes, charging what the next leg needs (the car starts with
 * `usableM` of range and charges up to that at most): the last stop before the destination is
 * often a short top-up. At the charger's power (capped at 150 kW: few cars charge faster on
 * average) and 85 % efficiency.
 */
fun chargingMinutes(stops: List<ChargingStop>, totalM: Double, usableM: Double): List<Int> {
    var left = usableM
    var at = 0.0
    return stops.mapIndexed { i, s ->
        left -= s.alongM - at
        at = s.alongM
        val next = (stops.getOrNull(i + 1)?.alongM ?: totalM) - s.alongM
        val chargeM = min(usableM - left, max(0.0, next - left))
        left += chargeM
        if (chargeM <= 0) {
            0
        } else {
            val kwh = chargeM / 1000 * KWH_PER_KM
            max(5, (kwh / (min(s.powerKw, 150.0) * 0.85) * 60).roundToInt())
        }
    }
}

/** Faster chargers first: a 150 kW charger saves more time than driving on to a 50 kW one. */
private fun powerTier(kw: Double) = if (kw >= 150) 0 else if (kw >= 100) 1 else 2

/**
 * Return the nearest vertex in the inclusive search window, keeping the first on a tie.
 * Between two vertices the distance to the charger can shrink by at most the length
 * of road travelled. Skip stretches too short to get within range or beat the best
 * distance so far. Leave a metre for rounding and still check the boundary vertex.
 */
private fun nearestVertex(
    shape: List<LngLat>, cum: DoubleArray, point: LngLat,
    fromM: Double = 0.0, toM: Double = Double.POSITIVE_INFINITY, maxDistance: Double = Double.POSITIVE_INFINITY,
): Int {
    var best = Double.POSITIVE_INFINITY
    var index = -1
    var i = firstSegment(cum, fromM)
    if (i < shape.size && cum[i] < fromM) i++
    while (i < shape.size && cum[i] <= toM) {
        val d = distanceM(shape[i], point)
        if (d < best) {
            best = d
            index = i
        }
        val skip = d - min(best, maxDistance) - 1.0
        i = if (skip > 0) max(i + 1, firstSegment(cum, cum[i] + skip)) else i + 1
    }
    return if (best <= maxDistance) index else -1
}

/**
 * Picks the charger to stop at among `candidates` near the route, within `fromM`..`toM` along
 * it: one with a free point before a full one, then the more powerful class, then the one
 * furthest along (`middle` false, to cover the most distance) or nearest the middle of the
 * window (`middle`, for the last stop: any spot in the window reaches the destination).
 */
fun pickCharger(candidates: List<ChargeLocation>, shape: List<LngLat>, cum: DoubleArray, fromM: Double, toM: Double, middle: Boolean = false): ChargingStop? {
    val mid = (fromM + toM) / 2
    fun rank(stop: ChargingStop) = (if (allTaken(stop.location)) 10 else 0) + powerTier(stop.powerKw)
    fun better(a: ChargingStop, b: ChargingStop): Boolean {
        if (rank(a) != rank(b)) return rank(a) < rank(b)
        if (middle) return abs(a.alongM - mid) < abs(b.alongM - mid)
        // further along; between two at about the same spot, the more powerful one
        if (abs(a.alongM - b.alongM) <= 2000) return a.powerKw > b.powerKw
        return a.alongM > b.alongM
    }
    var best: ChargingStop? = null
    for (loc in candidates) {
        val powerKw = fastestPower(loc)
        if (powerKw < MIN_POWER_KW) continue
        val index = nearestVertex(shape, cum, loc.at, fromM, toM, MAX_DETOUR_M)
        if (index < 0) continue
        val stop = ChargingStop(loc, cum[index], powerKw)
        if (best == null || better(stop, best)) best = stop
    }
    return best
}

/**
 * Charging stops for an electric car with `rangeKm` on a full battery, leaving fully charged.
 * Empty if the range covers the trip, null if no fast charger could be found for a stretch;
 * throws ChargersUnavailableException when the service didn't answer for one.
 * `chargedAt`: charging stations already on the route (metres along it): the car charges there.
 */
suspend fun planChargingStops(
    charging: ChargingApi, shape: List<LngLat>, rangeKm: Int,
    chargedAt: List<Double> = emptyList(), server: String? = null,
): List<ChargingStop>? = coroutineScope {
    val cum = cumulative(shape)
    val total = cum.lastOrNull() ?: 0.0
    val reach = rangeKm * 1000 * EV_USABLE
    val stops = ArrayList<ChargingStop>()
    val charged = chargedAt.sorted()
    suspend fun ask(line: List<LngLat>, radius: Double): List<ChargeLocation>? = try {
        charging.along(line, MIN_POWER_KW, radius, server).locations
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
    var ahead = emptyList<Pair<ChargingStretch, Deferred<List<ChargeLocation>?>>>()
    var from = 0.0
    while (total - from > reach) {
        // a stop the user already added within reach: charge there and go on from it (with some
        // slack: driving to it is a small detour the straight projection doesn't see)
        val existing = charged.lastOrNull { it > from && it <= from + reach * 1.15 }
        if (existing != null) {
            from = existing
            continue
        }
        // look in the last 40 % before the range runs out; for the last stop, only where the rest
        // of the trip is within range from there
        val last = total - from <= 2 * reach
        val windowFrom = max(from + reach * 0.6, if (last) total - reach else 0.0)
        val windowTo = from + reach
        // that stretch as a line, in pieces the service takes (one request each)
        val pieces = ArrayList<List<LngLat>>()
        var piece = ArrayList<LngLat>()
        var pieceFrom = windowFrom
        var lastAt = Double.NEGATIVE_INFINITY
        for (i in firstSegment(cum, windowFrom) until shape.size) {
            val at = cum[i]
            if (at < windowFrom) continue
            if (at > windowTo) break
            if (at - lastAt < POINT_EVERY_M && i + 1 < cum.size && cum[i + 1] <= windowTo) continue
            lastAt = at
            piece.add(shape[i])
            if (at - pieceFrom >= PIECE_M) {
                pieces.add(piece)
                piece = arrayListOf(shape[i])
                pieceFrom = at
            }
        }
        if (piece.size >= 2) pieces.add(piece)
        // Leave short trips and early misses alone. Only look ahead once, after two
        // successful stops with at least four more needed and no manual chargers.
        if (stops.size == 2 && charged.isEmpty() && total - from > 4 * reach && pieces.size == 1) {
            ahead = chargingStretches(shape, cum, windowFrom, reach).map { stretch ->
                stretch to async { ask(stretch.line, STRETCH_RADIUS_M) }
            }
        }
        // Wait only for this window. Cancel unused lookups when the plan ends.
        val area = ahead.firstOrNull { (a, _) -> a.from <= windowFrom && a.to >= windowTo }
        val cached = if (pieces.size == 1) area?.second?.await()?.let { chargersInWindow(it, pieces.single()) } else null
        val answers = if (cached != null) listOf(cached) else pieces.map { line -> async { ask(line, ALONG_M) } }.awaitAll()
        ensureActive()
        val found = answers.flatMap { it.orEmpty() }
        val stop = pickCharger(found, shape, cum, windowFrom, windowTo, middle = last)
        // nothing found because the service didn't answer is not "no charger there"
        if (stop == null && answers.any { it == null }) throw ChargersUnavailableException()
        if (stop == null) break
        stops.add(stop)
        from = stop.alongM
    }
    ahead.forEach { (_, answer) -> answer.cancel() }
    if (total - from > reach) null else stops
}

/**
 * Whether the charging stations already on a route (metres along it) carry the car to its end,
 * going from one to the next as [planChargingStops] does (with the same slack). The car's route
 * preview checks the route through the chargers it added with it: the detour to one can make a
 * leg longer than the range, and then it plans again from there (as the web app's EvStops.tsx
 * plans again for the route with the stops).
 */
fun rangeCovers(totalM: Double, rangeKm: Int, chargedAt: List<Double>): Boolean {
    val reach = rangeKm * 1000 * EV_USABLE
    val charged = chargedAt.sorted()
    var from = 0.0
    while (totalM - from > reach) {
        from = charged.lastOrNull { it > from && it <= from + reach * 1.15 } ?: return false
    }
    return true
}

/** Where along the route a point sits (its nearest vertex), to put charging stops between the stops in order. */
fun alongOf(shape: List<LngLat>, at: LngLat): Double {
    val cum = cumulative(shape)
    return cum.getOrElse(nearestVertex(shape, cum, at)) { 0.0 }
}
