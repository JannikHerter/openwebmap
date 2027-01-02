package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.firstSegment
import org.openwebmap.app.core.model.Charger
import org.openwebmap.app.core.model.EvPlug
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.Visit
import org.openwebmap.app.core.nav.stopsAlong
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * Charging stops for an electric car on a long trip: a port of the web app's directions/ev.ts.
 * Stop at a fast charger with the car's plug before the charge goes below the reserve. What the
 * car uses on the way: EvUse.kt.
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
        charger = Charger(location.source, powerKw),
    )
}

/** Fast charging: what a long trip needs. */
private const val MIN_POWER_KW = 50.0

/** For a car that can't charge at those. */
internal const val MIN_AC_KW = 11.0

private const val MAX_DETOUR_M = 1500.0

/** Chargers this far from the route are looked at (the detour check decides). */
private const val ALONG_M = 2000.0

/** The stretch is sent as a line with a point every so often, in pieces of at most … */
private const val POINT_EVERY_M = 500.0
private const val PIECE_M = 250_000.0

private fun chargesFast(plugs: Set<EvPlug>) = plugs.any { it != EvPlug.TYPE2 }
private fun minPowerKw(plugs: Set<EvPlug>) = if (chargesFast(plugs)) MIN_POWER_KW else MIN_AC_KW

/** The charging points worth a stop: fast ones the car has a plug for, else the slow ones. */
private fun fitting(loc: ChargeLocation, plugs: Set<EvPlug>) = loc.connectors.filter { c ->
    plugs.any { it.id == c.plug } && c.dc == chargesFast(plugs) && c.powerKw >= minPowerKw(plugs)
}

private fun fastestPower(loc: ChargeLocation, plugs: Set<EvPlug>): Double = fitting(loc, plugs).maxOfOrNull { it.powerKw } ?: 0.0

/** Every one of these points reported as taken (live feeds): a last resort. */
private fun allTaken(loc: ChargeLocation, plugs: Set<EvPlug>): Boolean {
    val fast = fitting(loc, plugs)
    return fast.isNotEmpty() && fast.all { it.available == 0 }
}

/** The charging API didn't answer for a stretch of the route (not: no charger there). */
class ChargersUnavailableException : Exception("chargers unavailable")

/** The battery on this trip, in metres of range (see [Use]). */
data class Battery(
    val fullM: Double,
    /** What is in it at the start. */
    val startM: Double,
    /** What must be left at every charger and at the destination. */
    val reserveM: Double,
    /** What a full one holds. */
    val kwh: Double,
    /** The car's own limit, on average until charging gets slow. */
    val chargeKw: Double,
    val plugs: Set<EvPlug>,
) {
    /*
     * How far the car gets without going below the reserve: from the start, and after charging
     * to where it gets slow or to the top. `needReach`: to a charger, if there is none before.
     * A car at 25 % that should keep 20 % may use half of what it has to get to one.
     */
    internal val startReach get() = max(0.0, startM - reserveM)
    internal val needReach get() = max(startM - reserveM, startM / 2)

    /** Without charging. A car below the reserve already can't keep it: half does. */
    internal val coverReach get() = if (startReach > 0) startReach else needReach
    internal val fastReach get() = fullM * FAST_SHARE - reserveM
    internal val fullReach get() = fullM - reserveM
}

val RouteOptions.battery: Battery
    get() = (evRangeKm * 1000.0).let {
        Battery(
            fullM = it, startM = it * evStartPct / 100, reserveM = it * evReservePct / 100,
            // (without its size: a mid-size car's)
            kwh = evBatteryKwh.known ?: (evRangeKm * RANGE_KWH_PER_KM),
            // (alternating current doesn't slow down)
            chargeKw = if (chargesFast(evPlugs)) (evMaxKw * AVERAGE_SHARE).known ?: USUAL_KW else evMaxKw.known ?: MIN_AC_KW,
            plugs = evPlugs,
        )
    }

private val Double.known get() = takeIf { it > 0 }

/** Few cars charge faster on average. */
private const val USUAL_KW = 150.0

/** A car holds its fastest charging only for a while: on average about this share of it. */
private const val AVERAGE_SHARE = 0.7

/** Above this share of a full battery every car charges slowly. */
private const val FAST_SHARE = 0.8
private const val SLOW_KW = 50.0

/** A stop already on the route may be a bit further than the range: driving to it is a small detour. */
private const val SLACK = 1.15

/**
 * Shares of a full battery on arrival (after a drive that used much and one that used little) and
 * on departure. Minutes spent charging, null without a known rate. Extra minutes are what the
 * driver would need beyond the stay to keep the reserve even on the higher use.
 */
data class Charge(
    val arrive: Span<Double>, val leave: Double, val minutes: Span<Int>?, val extraMin: Int = 0,
    /** A short stay leaves different amounts in the battery on the two drives. */
    val leaveHigh: Double = leave,
) {
    /** One time for the clock during guidance: the middle. */
    val plannedMinutes get() = minutes?.let { (it.low + it.high) / 2 } ?: 0
}

/** A station already on the trip. Keep its index: the same station can be visited twice. */
data class ChargingPlace(val alongM: Double, val viaIndex: Int, val charger: Charger? = null, val stayMin: Int? = null)

/** In the order chargePlan visits them. Prefer the actual leg ends, as on the web. */
fun chargingPlaces(route: Route, via: List<Place>): List<ChargingPlace> {
    val stations = via.withIndex().filter { it.value.category == "amenity=charging_station" }
    if (stations.isEmpty()) return emptyList()
    val ends = stopsAlong(route, via.size)
    return stations.map { (i, p) ->
        ChargingPlace(ends?.get(i) ?: alongOf(route.shape, p.lngLat), i, p.charger, stayMin = p.visit?.stayMin)
    }.sortedBy { it.alongM }
}

/** Only accepted stops count towards the arrival time. A stay set by the driver still wins in visitsOf. */
fun List<Place>.withChargingMinutes(charged: List<ChargingPlace>, use: Use, battery: Battery): List<Place> {
    if (charged.isEmpty()) return this
    val charges = if (use.coveredBy(battery)) null else chargePlan(emptyList(), use, battery, charged).others
    val via = toMutableList()
    charged.forEachIndexed { i, station ->
        val index = station.viaIndex
        via[index] = via[index].copy(plannedChargingMinutes = charges?.get(i)?.plannedMinutes ?: 0)
    }
    return via
}

/** `stops`: the planned ones; `others`: at the stations that were stops already. */
data class ChargePlan(val stops: List<Charge>, val others: List<Charge>, val arrive: Span<Double>) {
    val minutes: List<Int> get() = stops.map { it.plannedMinutes }

    /** A charge may fit in the wait here or shorten one further on (web: ev.ts stoppedMinutes). */
    fun stoppedMinutes(
        via: List<Place>, existing: List<ChargingPlace>, suggestions: List<ChargingStop>,
        route: Route, time: PlannedTime?,
    ): Span<Int>? {
        if (via.none { it.visit?.isFixed == true }) {
            // Stays set by the driver already include charging.
            val stays = via.sumOf { it.visit?.stayMin ?: 0 }
            val added = stops + others.filterIndexed { i, _ -> existing[i].stayMin == null }
            return Span(stays + added.sumOf { it.minutes?.low ?: 0 }, stays + added.sumOf { it.minutes?.high ?: 0 })
        }
        if (time == null || route.legTimesS.size != via.size + 1) return null
        val legs = knownLegs(route.legTimesS)?.toMutableList() ?: return null
        val at = existing.indices.associate { existing[it].viaIndex to others[it].minutes }
        val all = via.mapIndexed { i, place -> place.visit to at[i] }.toMutableList()
        // A suggestion has no leg yet. Keep the whole drive on the leg to the next waypoint.
        if (suggestions.isNotEmpty()) {
            val ends = stopsAlong(route, via.size) ?: via.map { alongOf(route.shape, it.lngLat) }
            suggestions.forEachIndexed { i, stop ->
                val index = i + ends.count { it <= stop.alongM }
                all.add(index, null to stops[i].minutes)
                legs.add(index, 0.0)
            }
        }
        fun total(minutes: (Span<Int>) -> Int): Int {
            val visits = all.map { (visit, charge) ->
                if (visit?.stayMin != null || charge == null) visit
                else (visit ?: Visit()).copy(stayMin = minutes(charge))
            }
            val times = tripTimes(legs, listOf(null) + visits + null, time, time.atMs)
            return (waits(times).sum() / 60.0).roundToInt()
        }
        return Span(total { it.low }, total { it.high })
    }

    /** Whether less can be left somewhere than should be, in the steps of five the plan shows. */
    fun below(reservePct: Int) = ((stops + others).map { it.arrive } + arrive).any { (it.low * 20).roundToInt() * 5 < reservePct }
}

/**
 * The battery at each stop and at the destination, charging what the next leg needs and the
 * reserve: the last stop before the destination is often a short top-up. At the power that both
 * the charger and the car manage (much less near the top) and 85 % efficiency.
 * Aim for the higher use, but never count on more charge than fits in a stay the driver set.
 */
fun chargePlan(stops: List<ChargingStop>, use: Use, battery: Battery, others: List<ChargingPlace> = emptyList()): ChargePlan {
    val full = battery.fullM
    val totalM = use.cum.lastOrNull() ?: 0.0
    fun used(values: DoubleArray, fromM: Double, toM: Double) = valueAt(use.cum, values, toM) - valueAt(use.cum, values, fromM)
    // what is left when the drive so far used much, and when it used little
    var least = battery.startM
    var most = battery.startM
    var at = 0.0
    fun driveTo(m: Double): Span<Double> {
        least = max(0.0, least - used(use.high, at, m))
        most = max(0.0, most - used(use.low, at, m))
        at = m
        return Span(least / full, most / full)
    }
    data class TopUp(val left: Double, val minutes: Int, val extraMin: Int = 0)
    fun charge(alongM: Double, nextM: Double, powerKw: Double?, stayMin: Int?): Charge {
        val arrive = driveTo(alongM)
        val low = least
        val high = most
        val to = max(low, min(full, used(use.high, alongM, nextM) + battery.reserveM))
        if (to == low) return Charge(arrive, low / full, Span(0, 0))
        if (powerKw == null) {
            // With a time limit and no charging rate, no gain is certain.
            if (stayMin != null) return Charge(arrive, low / full, null)
            least = to
            most = max(high, to)
            return Charge(arrive, to / full, null)
        }
        // Metres of range gained per minute, before and after the battery reaches 80%.
        fun rate(kw: Double) = minOf(powerKw, battery.chargeKw, kw) * 0.85 * full / (60 * battery.kwh)
        val fast = rate(battery.chargeKw)
        val slow = rate(SLOW_KW)
        fun chargeFrom(from: Double): TopUp {
            if (from >= to) return TopUp(from, 0)
            val fastM = max(0.0, min(to, full * FAST_SHARE) - from)
            val slowM = max(0.0, to - from - fastM)
            val time = fastM / fast + slowM / slow
            if (stayMin == null) return TopUp(to, max(5, (time / 5).roundToInt() * 5))
            // A six-minute charge looks like five. Compare before rounding for display.
            val neededMin = ceil(time).toInt()
            if (neededMin <= stayMin) return TopUp(to, neededMin)
            val gained = min(fastM, stayMin * fast) + max(0.0, stayMin - fastM / fast) * slow
            return TopUp(from + gained, stayMin, neededMin - stayMin)
        }
        val lowCharge = chargeFrom(low)
        val highCharge = chargeFrom(high)
        least = lowCharge.left
        most = highCharge.left
        return Charge(
            arrive, least / full, Span(highCharge.minutes, lowCharge.minutes), lowCharge.extraMin,
            leaveHigh = if (lowCharge.extraMin > 0) most / full else least / full,
        )
    }
    val all = (stops.map { it.alongM to it } + others.map { it.alongM to it }).sortedBy { it.first }
    val charges = all.mapIndexed { i, (at, stop) ->
        val existing = stop as? ChargingPlace
        val powerKw = (stop as? ChargingStop)?.powerKw ?: existing?.charger?.powerKw
        stop to charge(at, all.getOrNull(i + 1)?.first ?: totalM, powerKw, existing?.stayMin)
    }
    val (planned, there) = charges.partition { it.first is ChargingStop }
    return ChargePlan(planned.map { it.second }, there.map { it.second }, driveTo(totalM))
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
fun pickCharger(candidates: List<ChargeLocation>, shape: List<LngLat>, cum: DoubleArray, fromM: Double, toM: Double, middle: Boolean = false, plugs: Set<EvPlug> = setOf(EvPlug.CCS)): ChargingStop? {
    val mid = (fromM + toM) / 2
    fun rank(stop: ChargingStop) = (if (allTaken(stop.location, plugs)) 10 else 0) + powerTier(stop.powerKw)
    fun better(a: ChargingStop, b: ChargingStop): Boolean {
        if (rank(a) != rank(b)) return rank(a) < rank(b)
        if (middle) return abs(a.alongM - mid) < abs(b.alongM - mid)
        // further along; between two at about the same spot, the more powerful one
        if (abs(a.alongM - b.alongM) <= 2000) return a.powerKw > b.powerKw
        return a.alongM > b.alongM
    }
    var best: ChargingStop? = null
    for (loc in candidates) {
        val powerKw = fastestPower(loc, plugs)
        if (powerKw <= 0) continue
        val index = nearestVertex(shape, cum, loc.at, fromM, toM, MAX_DETOUR_M)
        if (index < 0) continue
        val stop = ChargingStop(loc, cum[index], powerKw)
        if (best == null || better(stop, best)) best = stop
    }
    return best
}

/** The stretch of the route from `fromM` to `toM` as lines the service takes, one request each. */
private fun linesAlong(shape: List<LngLat>, cum: DoubleArray, fromM: Double, toM: Double): List<List<LngLat>> {
    val pieces = ArrayList<List<LngLat>>()
    var piece = ArrayList<LngLat>()
    var pieceFrom = fromM
    var lastAt = Double.NEGATIVE_INFINITY
    for (i in firstSegment(cum, fromM) until shape.size) {
        val at = cum[i]
        if (at < fromM) continue
        if (at > toM) break
        if (at - lastAt < POINT_EVERY_M && i + 1 < cum.size && cum[i + 1] <= toM) continue
        lastAt = at
        piece.add(shape[i])
        if (at - pieceFrom >= PIECE_M) {
            pieces.add(piece)
            piece = arrayListOf(shape[i])
            pieceFrom = at
        }
    }
    if (piece.size >= 2) pieces.add(piece)
    return pieces
}

private class Window(val from: Double, val to: Double, val middle: Boolean = false)

/**
 * Charging stops for an electric car. Empty if the battery covers the trip, null if no fast
 * charger could be found for a stretch; throws ChargersUnavailableException when the service
 * didn't answer for one.
 * `use`: planned for a drive that uses much.
 * `chargedAt`: charging stations already on the route (metres along it): the car charges there.
 */
suspend fun planChargingStops(
    charging: ChargingApi, shape: List<LngLat>, use: Use, battery: Battery,
    chargedAt: List<Double> = emptyList(), server: String? = null,
): List<ChargingStop>? {
    // everything below is in metres of range used so far, but for where to look for chargers
    val cum = use.cum
    val total = use.high.lastOrNull() ?: 0.0
    val stops = ArrayList<ChargingStop>()
    val charged = chargedAt.map(use::usedAt).sorted()
    var from = 0.0
    if (total <= battery.coverReach) return emptyList()
    var usual = battery.startReach
    var most = battery.needReach
    var held = battery.startM
    var first = true
    do {
        // a stop the user already added within reach: charge there and go on from it
        val existing = charged.lastOrNull { it > from && it <= from + min(most * SLACK, held) }
        if (existing != null) {
            from = existing
        } else {
            // look in the last 40 % before the range runs out; for the last stop, only where the rest
            // of the trip is within range from there
            val last = total - from <= usual + battery.fastReach
            val best = max(from + usual * 0.6, if (last) total - battery.fastReach else 0.0)
            val further = Window(from + usual, from + most)
            val earlier = Window(if (first) 0.0 else from + usual * 0.1, best)
            // none in the first: rather charge slowly to the top and get further, then stop early.
            // But at the start getting further uses up the reserve.
            val windows = listOf(Window(best, from + usual, middle = last)) +
                if (first) listOf(earlier, further) else listOf(further, earlier)
            val stop = windows.firstNotNullOfOrNull { w ->
                val fromM = valueAt(use.high, cum, w.from)
                val toM = valueAt(use.high, cum, w.to)
                if (toM <= fromM) return@firstNotNullOfOrNull null
                val answers = coroutineScope {
                    linesAlong(shape, cum, fromM, toM).map { line ->
                        async {
                            try {
                                charging.along(line, minPowerKw(battery.plugs), ALONG_M, server)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Exception) {
                                null
                            }
                        }
                    }.awaitAll()
                }
                val found = answers.flatMap { it?.locations.orEmpty() }
                pickCharger(found, shape, cum, fromM, toM, w.middle, battery.plugs)
                    // nothing found because the service didn't answer is not "no charger there"
                    ?: if (null in answers) throw ChargersUnavailableException() else null
            } ?: return null
            stops.add(stop)
            from = use.usedAt(stop.alongM)
        }
        usual = battery.fastReach
        most = battery.fullReach
        held = battery.fullM
        first = false
    } while (total - from > most)
    return stops
}

/**
 * Whether the battery and the charging stations already on a route (metres along it) carry the
 * car to its end, going from one to the next as [planChargingStops] does (with the same slack).
 * The car's route preview checks the route through the chargers it added with it: the detour to
 * one can make a leg longer than the range, and then it plans again from there (as the web app's
 * EvStops.tsx plans again for the route with the stops). On a drive that uses much.
 */
fun Use.coveredBy(battery: Battery, chargedAt: List<Double> = emptyList()): Boolean =
    rangeCovers(high.lastOrNull() ?: 0.0, battery, chargedAt.map(::usedAt))

/** All in metres of range used. */
internal fun rangeCovers(totalM: Double, battery: Battery, chargedAt: List<Double> = emptyList()): Boolean {
    val charged = chargedAt.sorted()
    var from = 0.0
    var enough = battery.coverReach
    var most = battery.needReach
    var held = battery.startM
    while (totalM - from > enough) {
        from = charged.lastOrNull { it > from && it <= from + min(most * SLACK, held) } ?: return false
        enough = battery.fullReach
        most = enough
        held = battery.fullM
    }
    return true
}

/** Where along the route a point sits (its nearest vertex), to put charging stops between the stops in order. */
fun alongOf(shape: List<LngLat>, at: LngLat): Double {
    val cum = cumulative(shape)
    return cum.getOrElse(nearestVertex(shape, cum, at)) { 0.0 }
}
