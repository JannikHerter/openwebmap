package org.openwebmap.app.core.nav

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import java.time.Instant
import java.time.ZoneId
import kotlin.math.ceil

/*
 * Where the car was parked: set by hand, or remembered when a car trip arrives or is ended
 * close to its destination (on this device only). A port of the web app's parking/parked.ts and
 * nav/Navigation.tsx (its `writeStored("parking", …)`). The reminder is this app's alone: a web
 * page can't promise one.
 */

/** The parked car as a place (not "parking": cards saved under that id before stay plain places). */
const val PARKED_ID = "parked-car"

const val MAX_PARKED_NOTE = 200

/** "End" this close to the destination still remembers where the car is parked. */
const val PARK_ON_END_M = 300.0

/** How long before the end the reminder comes, on top of the walk back, in minutes. */
const val PARKED_SPARE_MIN = 10

@Serializable
data class ParkedCar(
    val lon: Double,
    val lat: Double,
    /** epoch ms */
    val atMs: Long,
    val note: String? = null,
    /** When the parking time ends (epoch ms). */
    val untilMs: Long? = null,
    val spareMin: Int = PARKED_SPARE_MIN,
    /** The way back on foot from where the app last saw the phone, in minutes (0: not known). */
    val walkMin: Int = 0,
) {
    val lngLat: LngLat get() = LngLat(lon, lat)

    /** When to remind: early enough to walk back, with the spare time left at the car. */
    val remindAtMs: Long? get() = untilMs?.let { it - (spareMin + walkMin) * MINUTE_MS }
}

private const val MINUTE_MS = 60_000L
private const val DAY_MS = 24 * 60 * MINUTE_MS

/** Further away nobody walks back: the way there isn't one on foot. */
private const val MAX_WALK_M = 5_000.0

/** Streets and paths are up to about this much longer: rather too early than too late. */
private const val WALK_DETOUR = 1.5
private const val WALK_MPS = 1.25

/**
 * In minutes, at least one: 0 stands for "not known". An estimate made on the phone: asking the
 * router would send both spots to the server.
 */
fun walkBackMin(from: LngLat, car: LngLat): Int {
    val straight = distanceM(from, car)
    return if (straight > MAX_WALK_M) 0 else ceil(straight * WALK_DETOUR / WALK_MPS / 60).toInt().coerceAtLeast(1)
}

/** A time picked on a clock: the next time it is that time (23:50, "until 1:30" is tomorrow). */
fun nextTime(pickedMs: Long, nowMs: Long, zone: ZoneId): Long {
    // (days of the calendar: one of them has 23 hours, one 25)
    val picked = Instant.ofEpochMilli(pickedMs).atZone(zone)
    return generateSequence(picked) { it.plusDays(1) }.map { it.toInstant().toEpochMilli() }.first { it > nowMs }
}

/**
 * The end after a new time was picked on its clock, on the end's day (`untilMs`: the end so far).
 * One less than a day away starts from today again: 4:00 picked in the afternoon by mistake is
 * tomorrow's, but its correction to 16:00 is today's. One days ahead keeps its day.
 */
fun endOnClock(pickedMs: Long, untilMs: Long?, nowMs: Long, zone: ZoneId): Long {
    if (untilMs != null && untilMs >= nowMs + DAY_MS) return nextTime(pickedMs, nowMs, zone)
    val today = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
    val picked = Instant.ofEpochMilli(pickedMs).atZone(zone).with(today)
    return nextTime(picked.toInstant().toEpochMilli(), nowMs, zone)
}

/** A car or a motorbike is parked where it arrives; a truck isn't one's own to come back to. */
fun parksVehicle(costing: String) = costing == "auto" || costing == "motorcycle" || costing == "motor_scooter"

/** Arrived with a vehicle that parks: where it is. */
fun parkedOnArrival(state: NavState, nowMs: Long): ParkedCar? {
    if (state.simulated || !state.arrived || !parksVehicle(state.route.costing)) return null
    val fix = state.fix ?: return null
    return ParkedCar(fix.lngLat.lon, fix.lngLat.lat, nowMs)
}

/** Ended close to the destination (along the route and as the crow flies): that's where it's parked. */
fun parkedOnEnd(state: NavState, nowMs: Long): ParkedCar? {
    if (state.simulated || state.arrived || !parksVehicle(state.route.costing)) return null
    val fix = state.fix ?: return null
    val progress = state.progress ?: return null
    if (progress.remainingM >= PARK_ON_END_M) return null
    if (distanceM(fix.lngLat, state.route.shape.last()) >= PARK_ON_END_M) return null
    return ParkedCar(fix.lngLat.lon, fix.lngLat.lat, nowMs)
}
