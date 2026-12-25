package org.openwebmap.app.core.model

import org.openwebmap.app.core.api.BurntArea
import org.openwebmap.app.core.api.FIRES_PRECISION
import org.openwebmap.app.core.api.FiresAnswer
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.distanceM
import java.time.Instant
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.pow

/*
 * The wildfire layer's data, a port of the web app's fires/fires.ts, which has the reasons for
 * the limits (docs/data-sources/fires.md).
 */

private const val HOUR = 3_600_000L
private const val NEW_MS = 6 * HOUR
private const val SHOWN_MS = 24 * HOUR
private const val UNKNOWN_MS = 16 * HOUR
private const val OLD_MS = 3 * HOUR
private const val BURNT_OLD_MS = 48 * HOUR

/** How far from its dot the heat may be: half of the coarsest satellite's squares (m). */
const val SPOT_RADIUS_M = 500.0

/** Heat a satellite saw. `usual`: heat is seen there all year, a factory, a gas flare, a volcano. */
data class FireSpot(val at: Long, val satellite: String, val lngLat: LngLat, val usual: Boolean)

class Burnt(val burnt: BurntArea, val area: WarningArea)

/** `spots`: the newest last, drawn over the others. `newest`: the newest image (ms). */
class FiresData(val bounds: BBox, val spots: List<FireSpot>, val burnt: List<Burnt>, val checked: Long, val burntChecked: Long) {
    val newest: Long? = spots.lastOrNull()?.at
}

private fun epochMs(iso: String?): Long? = iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

fun readFires(answer: FiresAnswer): FiresData {
    val (west, south, east, north) = answer.bounds
    return FiresData(
        BBox(west, south, east, north),
        answer.passes.flatMap { pass ->
            val at = epochMs(pass.at) ?: return@flatMap emptyList()
            fun read(line: String, usual: Boolean) = decodePolyline(line, FIRES_PRECISION).map { FireSpot(at, pass.satellite, it, usual) }
            read(pass.spots, false) + read(pass.usual, true)
        }.sortedBy { it.at },
        answer.burnt.map { Burnt(it, areaOf(it.shape)) },
        epochMs(answer.checked) ?: 0,
        epochMs(answer.burntChecked) ?: 0,
    )
}

private fun FiresData.unknown(nowMs: Long) = newest == null || nowMs - newest > UNKNOWN_MS

/** The heat to show: none when the newest image is too old to say what burns. */
fun FiresData.spotsAt(nowMs: Long): List<FireSpot> = if (unknown(nowMs)) emptyList() else spots.filter { nowMs - it.at <= SHOWN_MS }

fun FiresData.burntKnown(nowMs: Long): Boolean = nowMs - burntChecked <= BURNT_OLD_MS

fun FiresData.burntAt(nowMs: Long): List<Burnt> = if (burntKnown(nowMs)) burnt else emptyList()

/** `NONE`: no satellite saw heat in the view (a factory can burn too), which is not the same as no fire. `UNKNOWN`: no image is new enough. */
enum class FiresLook { UNKNOWN, NOT_HERE, OLD, NONE }

/** What to say about a view; null: there is heat in it. */
fun FiresData.lookAt(view: BBox, center: LngLat, nowMs: Long): FiresLook? = when {
    !bounds.contains(center) -> FiresLook.NOT_HERE
    unknown(nowMs) -> FiresLook.UNKNOWN
    nowMs - checked > OLD_MS -> FiresLook.OLD
    spotsAt(nowMs).any { view.contains(it.lngLat) } -> null
    else -> FiresLook.NONE
}

/** Further in, a tap is about a street or a house, no longer about the square a satellite saw. */
private const val TAP_BELOW_ZOOM = 14.0

/** A finger's radius (dp). */
private const val TAP_DP = 14

data class FiresAt(val spot: FireSpot?, val burnt: BurntArea?)

/** What is at a tap: the newest heat (a fire before a factory), and the burnt area. */
fun FiresData.at(at: LngLat, zoom: Double, nowMs: Long): FiresAt? {
    if (zoom >= TAP_BELOW_ZOOM) return null
    val metresPerDp = 78_271.5 * cos(at.lat * PI / 180) / 2.0.pow(zoom)
    val reach = max(SPOT_RADIUS_M, TAP_DP * metresPerDp)
    val near = spotsAt(nowMs).filter { distanceM(it.lngLat, at) <= reach }
    val spot = near.lastOrNull { !it.usual } ?: near.lastOrNull()
    val burnt = burntAt(nowMs).lastOrNull { it.area.contains(at) }?.burnt
    return if (spot != null || burnt != null) FiresAt(spot, burnt) else null
}

/** How the map draws it: "new", "older" or "usual". */
fun FireSpot.kind(nowMs: Long): String = if (usual) "usual" else if (nowMs - at <= NEW_MS) "new" else "older"
