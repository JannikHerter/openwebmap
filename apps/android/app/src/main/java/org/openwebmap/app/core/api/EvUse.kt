package org.openwebmap.app.core.api

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.firstSegment
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.evKwhPer100Km
import java.time.Instant
import java.time.ZoneOffset
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/*
 * What an electric car uses on a route, from the speed on each road, the climbs and the cold:
 * always as a range, since the car, its load, the wind and the driver change it as much. A port
 * of the web app's directions/evUse.ts and the requests of useTripUse.ts. The figures and what
 * they were checked against: docs/data-sources/charging.md#what-a-trip-uses.
 */

/** Height of the road at a point of the route. */
data class Height(val alongM: Double, val heightM: Double)

/** Outside temperature at a point of the route, when the car gets there; `source`: whose forecast. */
data class Warmth(val alongM: Double, val tempC: Double, val source: String = "dwd")

/** From a trip that goes well to one that doesn't, of anything the use decides. */
data class Span<T>(val low: T, val high: T)

/**
 * The battery used up to each vertex of the route (`cum`: in metres along it), in metres of the
 * car's range, by a drive that needs little and by one that needs much.
 */
class Use(val cum: DoubleArray, val low: DoubleArray, val high: DoubleArray) {
    /** By a drive that uses much. */
    internal fun usedAt(alongM: Double) = valueAt(cum, high, alongM)
}

/** The use on a route with what it was worked out from: no heights or temperatures when not known. */
class TripUse(val route: Route, val heights: List<Height> = emptyList(), val warmth: List<Warmth> = emptyList()) {
    val use = tripUse(route, heights, warmth)
}

/**
 * Carmakers' ranges (WLTP) fit the use on a flat road at this speed in mild weather. The range
 * the driver typed is read as such a one: at 120 km/h it lasts for three quarters of the way.
 */
private const val RANGE_KMH = 90.0
val RANGE_KWH_PER_KM = evKwhPer100Km(RANGE_KMH) / 100

/** The driver, the load, the wind and the tyres. */
private const val SPREAD = 0.1

/** Lifting a mid-size car with its load (2 t) by a metre, and what the motor loses doing it. */
private const val KWH_PER_M_UP = 0.006

/** What braking downhill brings back of it: less with a full battery or on a steep road. */
private const val REGAINED_LOW = 0.7
private const val REGAINED_HIGH = 0.45

/** Without a forecast: about the yearly mean of central Europe. */
const val ASSUMED_C = 10.0
private const val MILD_C = 20.0

/** Cold air, tyres and battery, per degree. */
private const val COLD_SHARE = 0.005

/** Heating per degree, with a heat pump and without. */
private const val HEATING_KW_LOW = 0.05
private const val HEATING_KW_HIGH = 0.15

/** Air conditioning per degree above this. */
private const val HOT_C = 25.0
private const val COOLING_KW = 0.1

/** Ups and downs below this are bumps in the height data more often than hills. */
private const val HILL_M = 20.0

/** The heights where the road turned from up to down or went on by a hill's worth. */
private fun hills(heights: List<Height>): List<Height> {
    val out = ArrayList<Height>()
    for (h in heights) if (out.isEmpty() || abs(h.heightM - out.last().heightM) >= HILL_M) out += h
    return out
}

/** Metres uphill in all. */
fun climbM(heights: List<Height>): Double = hills(heights).zipWithNext { a, b -> max(0.0, b.heightM - a.heightM) }.sum()

private fun kmhOf(lengthM: Double, timeS: Double): Double? = if (lengthM > 0 && timeS > 0) lengthM / timeS * 3.6 else null

/** The use at a steady speed on a flat road (kWh per km). */
private fun kwhPerKm(kmh: Double, tempC: Double): Span<Double> {
    val cold = max(0.0, MILD_C - tempC)
    val driving = evKwhPer100Km(kmh) / 100 * (1 + cold * COLD_SHARE)
    // the slower the car, the longer it heats
    fun perKm(heatingKw: Double) = driving + (cold * heatingKw + max(0.0, tempC - HOT_C) * COOLING_KW) / max(kmh, 10.0)
    return Span(perKm(HEATING_KW_LOW) * (1 - SPREAD), perKm(HEATING_KW_HIGH) * (1 + SPREAD))
}

/** `heights` empty: as if the road was flat; `warmth` along the route, empty: [ASSUMED_C]. */
fun tripUse(route: Route, heights: List<Height> = emptyList(), warmth: List<Warmth> = emptyList()): Use {
    val cum = cumulative(route.shape)
    val usual = kmhOf(route.lengthM, route.timeS) ?: RANGE_KMH
    val turns = hills(heights)
    val low = DoubleArray(cum.size)
    val high = DoubleArray(cum.size)
    var maneuver = 0
    var turn = 0
    var near = 0
    // kept from piece to piece: most have the speed and temperature of the one before
    var kmh = Double.NaN
    var tempC = Double.NaN
    var flat = Span(0.0, 0.0)
    for (i in 1 until cum.size) {
        val from = cum[i - 1]
        val length = cum[i] - from
        while (maneuver < route.maneuvers.size && route.maneuvers[maneuver].endShapeIndex < i) maneuver++
        while (turn + 1 < turns.size && turns[turn + 1].alongM <= from) turn++
        // the forecast nearest to it
        while (near + 1 < warmth.size && abs(warmth[near + 1].alongM - cum[i]) < abs(warmth[near].alongM - cum[i])) near++
        val speed = route.maneuvers.getOrNull(maneuver)?.let { kmhOf(it.lengthM, it.timeS) } ?: usual
        val degrees = warmth.getOrNull(near)?.tempC ?: ASSUMED_C
        if (speed != kmh || degrees != tempC) {
            kmh = speed
            tempC = degrees
            flat = kwhPerKm(speed, degrees)
        }
        val a = turns.getOrNull(turn)
        val b = turns.getOrNull(turn + 1)
        val slope = if (a != null && b != null && from >= a.alongM) (b.heightM - a.heightM) / max(1.0, b.alongM - a.alongM) else 0.0
        val lift = slope * length * KWH_PER_M_UP
        // A descent gives back at most what the car uses on it, so the charge never rises on the
        // way: there may be no room in the battery for more.
        fun used(perKm: Double, regained: Double) =
            max(0.0, perKm * length / 1000 + if (lift > 0) lift else lift * regained) / (RANGE_KWH_PER_KM / 1000)
        low[i] = low[i - 1] + used(flat.low, REGAINED_LOW)
        high[i] = high[i - 1] + used(flat.high, REGAINED_HIGH)
    }
    return Use(cum, low, high)
}

/** The value of `ys` where `xs` (never falling) reaches `x`. */
internal fun valueAt(xs: DoubleArray, ys: DoubleArray, x: Double): Double {
    if (xs.isEmpty()) return 0.0
    if (x <= xs.first()) return ys.first()
    if (x > xs.last()) return ys.last()
    val i = firstSegment(xs, x)
    return ys[i] + (ys[i + 1] - ys[i]) * (x - xs[i]) / (xs[i + 1] - xs[i])
}

/** One forecast for each stretch of at most this length, and no more than … */
private const val FORECAST_EVERY_M = 200_000.0
private const val MAX_FORECASTS = 4

/** Where to ask for the weather, and when the car gets there. */
data class ForecastPoint(val at: LngLat, val alongM: Double, val timeMs: Long)

fun forecastPoints(shape: List<LngLat>, timeS: Double, departMs: Long): List<ForecastPoint> {
    val cum = cumulative(shape)
    val total = cum.lastOrNull() ?: 0.0
    if (total <= 0) return emptyList()
    val n = min(MAX_FORECASTS, ceil(total / FORECAST_EVERY_M).toInt())
    return List(n) { i ->
        val alongM = total * (i + 0.5) / n
        ForecastPoint(shape[firstSegment(cum, alongM) + 1], alongM, departMs + (timeS * 1000 * alongM / total).toLong())
    }
}

private const val HOUR_MS = 3_600_000L

/** The temperature a forecast has for a time: of the hour, else the middle of the day's range. */
fun Forecast.tempAt(timeMs: Long): Double? {
    hours.firstOrNull { h -> runCatching { Instant.parse(h.time).toEpochMilli() }.getOrNull()?.let { abs(it - timeMs) <= HOUR_MS / 2 } == true }
        ?.let { return it.tempC }
    // (the day in UTC: around midnight the next one's range is as good)
    val date = Instant.ofEpochMilli(timeMs).atOffset(ZoneOffset.UTC).toLocalDate().toString()
    return days.firstOrNull { it.date == date }?.let { (it.minC + it.maxC) / 2 }
}

/** The temperatures the car meets on the way; without those there is no forecast for. */
suspend fun warmthAlong(route: Route, departMs: Long, forecast: suspend (LngLat) -> Forecast?): List<Warmth> = coroutineScope {
    forecastPoints(route.shape, route.timeS, departMs).map { p ->
        async { forecast(p.at)?.let { f -> f.tempAt(p.timeMs)?.let { Warmth(p.alongM, it, f.source) } } }
    }.awaitAll().filterNotNull()
}
