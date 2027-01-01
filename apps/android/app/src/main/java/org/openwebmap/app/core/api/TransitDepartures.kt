package org.openwebmap.app.core.api

// DELFI sometimes omits parentId. Its IFOPT stop area is shared by the station (_G),
// platforms (:1) and boarding points (:3:54). Other feeds' ids are opaque.
private val DELFI_STOP = Regex("""^(de_de:\d{5}:\d+)(?:_G|:\d+(?::\d+)?)?$""")

private fun TransitStop.station(): String? {
    val id = parentId ?: stopId?.takeIf { it.isNotBlank() } ?: return null
    return DELFI_STOP.matchEntire(id)?.groupValues?.get(1) ?: id
}

private data class Connection(val from: String, val to: String, val vehicle: VehicleKind, val possibleOnCall: Boolean, val fare: Fare?)

private fun connection(trip: TransitItinerary): Connection? {
    if (trip.cancelled || trip.transfers != 0 || trip.legs.any { it.steps || it.stepsUnchecked }) return null
    val ride = trip.legs.singleOrNull { it.kind != LegKind.WALK } ?: return null
    if (ride.kind != LegKind.TRANSIT || ride.mode !in REGIONAL_MODES || ride.mode == "OTHER" ||
        ride.stayOn || ride.line.isNullOrBlank() || ride.from.cancelled || ride.to.cancelled
    ) return null
    val from = ride.from.station() ?: return null
    val to = ride.to.station() ?: return null
    if (from == to) return null
    return Connection(from, to, ride.vehicle ?: return null, ride.possibleOnCall, itineraryFare(trip))
}

/** Keep the planner's ranking and whole journeys. Never substitute one leg of a transfer,
 * infer departures from an interval, or assume two stops of the same name are one station. */
fun departureGroups(itineraries: List<TransitItinerary>): List<List<TransitItinerary>> {
    val results = mutableListOf<MutableList<TransitItinerary>>()
    val groups = mutableMapOf<Connection, MutableList<TransitItinerary>>()
    for (trip in itineraries) {
        val key = connection(trip)
        val group = key?.let { groups[it] }
        if (group == null) {
            val first = mutableListOf(trip)
            results.add(first)
            if (key != null) groups[key] = first
        } else {
            group.add(trip)
        }
    }
    return results
}

/** Leave as late as possible for an arrival deadline, including both walks. A later
 * page can also have journeys that would miss it. Otherwise keep the planner's pick.
 * The one the service suggests has all that weighed already. */
fun List<TransitItinerary>.preferredTrip(deadline: Long?): TransitItinerary =
    firstOrNull { it.recommended && !it.cancelled }
        ?: if (deadline == null) first() else filter { it.end <= deadline }.maxByOrNull { it.start } ?: first()
