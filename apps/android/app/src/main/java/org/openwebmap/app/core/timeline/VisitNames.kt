package org.openwebmap.app.core.timeline

import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace

/** What a visit is called, and where that came from. */
data class VisitName(val name: String, val label: PlaceLabel? = null, val saved: Boolean = false)

/** A name the user asked the server for, for the visit begun at `timeMs` (kept on the phone). */
data class LookedUpName(val timeMs: Long, val at: LngLat, val name: String)

/** A saved place this close to a visit's middle (and within its spread) is where it was. */
const val SAVED_MATCH_M = 120.0

/**
 * Names for visits, found on the phone (docs/research/2026-12-timeline.md "Naming"): a saved
 * place where the visit was (home and work first), else a name the user asked the server for
 * there, else the downloaded regions' search index. The server is never asked on its own: a
 * list of the places someone stayed at is the history itself. Without any of these the visit
 * has no name and the day view shows its coordinates, and a button to ask the server for it.
 */
class VisitNames(
    private val saved: () -> List<SavedPlace>,
    /** The names asked for so far (`TimelineStore.names`). */
    private val looked: () -> List<LookedUpName>,
    /** The app's language: the index's names are in it. */
    private val language: () -> String,
    /** The phone's own reverse search (a `Geocoder` over [PhoneOnly]); null where it knows nothing. */
    private val reverse: suspend (LngLat) -> Place?,
) {
    /** Names already looked up, by rounded position (about 10 m) and language: a day is shown again and again. */
    private val known = HashMap<Triple<Long, Long, String>, VisitName?>()

    suspend fun of(visit: Visit): VisitName? {
        savedAt(visit)?.let { return it }
        lookedUpAt(visit)?.let { return it }
        val key = Triple(Math.round(visit.center.lon * 10_000), Math.round(visit.center.lat * 10_000), language())
        synchronized(known) { if (key in known) return known[key] }
        val found = try {
            reverse(visit.center)?.let { VisitName(it.name) }
        } catch (_: ApiException) {
            null
        }
        synchronized(known) { known[key] = found }
        return found
    }

    /** The saved place nearest the visit's middle, if it is close enough; one with a label wins a tie. */
    fun savedAt(visit: Visit): VisitName? {
        val reach = maxOf(SAVED_MATCH_M, minOf(visit.radiusM, 2 * SAVED_MATCH_M))
        return saved()
            .map { it to distanceM(it.place.lngLat, visit.center) }
            .filter { it.second <= reach }
            .minWithOrNull(compareBy<Pair<SavedPlace, Double>>({ if (it.first.label != null || it.first.ownLabel != null) 0 else 1 }, { it.second }))
            ?.first?.let { VisitName(it.ownLabel ?: it.place.name, it.label, saved = true) }
    }

    /** The name asked for nearest the visit's middle, if it is close enough (the same place, another day). */
    fun lookedUpAt(visit: Visit): VisitName? {
        val reach = maxOf(SAVED_MATCH_M, minOf(visit.radiusM, 2 * SAVED_MATCH_M))
        return looked()
            .map { it to distanceM(it.at, visit.center) }
            .filter { it.second <= reach }
            .minByOrNull { it.second }
            ?.let { VisitName(it.first.name) }
    }

    /** Forget the names looked up on the phone (another region downloaded: what had none may have one now). */
    fun clear() = synchronized(known) { known.clear() }
}

/**
 * A connection that never reaches the server: what the timeline's lookups go through, so a
 * request that would leave the phone fails instead (a search engine or router over the
 * downloaded regions answers before it).
 */
object PhoneOnly : Http {
    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse =
        throw ApiException("the timeline asks nothing of the server: $path")

    override suspend fun postJson(path: String, body: String): HttpResponse =
        throw ApiException("the timeline asks nothing of the server: $path")
}
