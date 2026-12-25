package org.openwebmap.app.core.api

import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * "Every 10 min": how often a connection runs, from the connections of one plan. A port of the
 * web app's transit/frequency.ts: the same lines between the same stops, at least three
 * departures whose gaps agree (each within a quarter of the middle one, ±1 min), timetabled
 * times. Itinerary id → minutes.
 */
fun frequencies(itineraries: List<TransitItinerary>): Map<String, Int> {
    val groups = LinkedHashMap<String, MutableList<Pair<String, Long>>>()
    for (it in itineraries) {
        if (it.sections != null || it.legs.any { l -> l.kind == LegKind.RENTAL }) continue
        val rides = it.legs.filter { l -> l.kind == LegKind.TRANSIT }
        val first = rides.firstOrNull() ?: continue
        val key = rides.joinToString(">") { l -> "${l.line.orEmpty()}|${l.from.name}|${l.to.name}" }
        val departure = first.start - (first.departureDelayMin ?: 0) * 60_000L
        groups.getOrPut(key) { mutableListOf() }.add(it.id to departure)
    }
    val out = HashMap<String, Int>()
    for (group in groups.values) {
        val times = group.map { g -> g.second }.distinct().sorted()
        if (times.size < 3) continue
        val gaps = times.zipWithNext { a, b -> (b - a) / 60_000.0 }
        val middle = gaps.sorted()[gaps.size / 2]
        val regular = gaps.all { g -> abs(g - middle) <= middle / 4 + 1 }
        if (!regular || middle < 2 || middle > 60) continue
        for ((id, _) in group) out[id] = middle.roundToInt()
    }
    return out
}
