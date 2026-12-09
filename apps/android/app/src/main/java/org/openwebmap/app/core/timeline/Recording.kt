package org.openwebmap.app.core.timeline

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM

/*
 * When the timeline asks for positions, and how precisely (docs/research/2026-12-timeline.md
 * "Battery"). Without Google Play Services there is no activity recognition, so the phone's own
 * positions say whether it moves: while it does, GPS every few seconds (delivered in batches);
 * once it has stayed at one place for a few minutes, a rare low-power position and the
 * significant-motion sensor, which wakes the recording when the phone is carried off.
 */

enum class Pace { MOVING, STILL }

/** What to ask the platform's location service for. */
data class LocationAsk(
    val intervalMs: Long,
    /** GPS (high accuracy); otherwise the low-power providers (Wi-Fi and cell towers). */
    val precise: Boolean,
    /** Positions may be held back this long and delivered together (the chip keeps them meanwhile). */
    val maxDelayMs: Long,
)

data class RecordingRules(
    val movingIntervalMs: Long = 10_000L,
    val movingMaxDelayMs: Long = 60_000L,
    val stillIntervalMs: Long = 3 * 60_000L,
    /** Still for this long within `stillRadiusM`: the phone stays put. */
    val stillAfterMs: Long = 4 * 60_000L,
    val stillRadiusM: Double = 50.0,
    /** This far from where it stayed (and clearly more than the position's error): moving again. */
    val leaveRadiusM: Double = 120.0,
    /** Worse positions are not kept at all (also not used to decide anything). */
    val maxAccuracyM: Double = 500.0,
    /** A position this close to the last one kept, this soon after it, adds nothing. */
    val minStepM: Double = 5.0,
    val minStepMs: Long = 60_000L,
    /**
     * No position at all for this long while moving: the phone is indoors without a network
     * location (no Google or microG), where GPS finds nothing. It counts as still, so GPS rests.
     */
    val noFixMs: Long = 5 * 60_000L,
)

/**
 * The recording's state: fed every position the platform delivers (and the motion sensor's
 * wake-ups), it says which positions to keep and what to ask for next. Plain Kotlin, so the
 * whole day's decisions can be tested on recorded points.
 */
class RecordingPolicy(
    val rules: RecordingRules = RecordingRules(),
    /** The phone has a significant-motion sensor: while still, positions may be rare. */
    private val hasMotionSensor: Boolean = true,
) {
    var pace: Pace = Pace.MOVING
        private set

    /** Where the phone stays while still. */
    var stillAt: LngLat? = null
        private set

    private val recent = ArrayDeque<TimelinePoint>()
    private var lastKept: TimelinePoint? = null

    val ask: LocationAsk
        get() = when (pace) {
            Pace.MOVING -> LocationAsk(rules.movingIntervalMs, precise = true, maxDelayMs = rules.movingMaxDelayMs)
            // without the sensor nothing would notice leaving between two rare positions but
            // those positions themselves: they have to be GPS then
            Pace.STILL -> LocationAsk(rules.stillIntervalMs, precise = !hasMotionSensor, maxDelayMs = 0)
        }

    /**
     * A position from the platform. Returns whether to keep it in the timeline; [pace] may
     * have changed (the caller then asks anew with [ask]).
     */
    fun onPosition(p: TimelinePoint): Boolean {
        if ((p.accuracyM ?: 0.0) > rules.maxAccuracyM) return false
        // batches and several providers deliver out of order now and then: the newest counts
        val last = lastKept
        if (last != null && p.timeMs <= last.timeMs) return false
        when (pace) {
            Pace.MOVING -> {
                recent.addLast(p)
                // the window: the newest positions that just span `stillAfterMs`
                while (recent.size > 2 && p.timeMs - recent[1].timeMs >= rules.stillAfterMs) recent.removeFirst()
                stillCenter()?.let {
                    pace = Pace.STILL
                    stillAt = it
                    recent.clear()
                }
            }
            Pace.STILL -> {
                val at = stillAt
                val error = p.accuracyM ?: 0.0
                // (still without a place: GPS gave up indoors, the first position is the place)
                if (at == null) stillAt = p.at
                else if (distanceM(at, p.at) > maxOf(rules.leaveRadiusM, 2 * error)) wake()
            }
        }
        val keep = last == null || p.timeMs - last.timeMs >= rules.minStepMs || distanceM(last.at, p.at) >= rules.minStepM
        if (keep) lastKept = p
        return keep
    }

    /**
     * No position came for [RecordingRules.noFixMs] while moving (the caller's timer): still
     * where the last one was, until a position from elsewhere or the motion sensor says otherwise.
     */
    fun onNoFix() {
        if (pace != Pace.MOVING) return
        pace = Pace.STILL
        stillAt = recent.lastOrNull()?.at ?: lastKept?.at
        recent.clear()
    }

    /** The significant-motion sensor fired (the phone is carried, or in a moving car). */
    fun onMotion() {
        if (pace == Pace.STILL) wake()
    }

    private fun wake() {
        pace = Pace.MOVING
        stillAt = null
        recent.clear()
    }

    /**
     * The middle of the recent positions if they span `stillAfterMs` and all lie within
     * `stillRadiusM` of it (with their error, up to the radius again: Wi-Fi positions indoors
     * wander); null if the phone has moved in that time.
     */
    private fun stillCenter(): LngLat? {
        if (recent.size < 3 || recent.last().timeMs - recent.first().timeMs < rules.stillAfterMs) return null
        val center = LngLat(recent.sumOf { it.at.lon } / recent.size, recent.sumOf { it.at.lat } / recent.size)
        val fits = recent.all { distanceM(center, it.at) <= rules.stillRadiusM + minOf(it.accuracyM ?: 0.0, rules.stillRadiusM) }
        return center.takeIf { fits }
    }
}
