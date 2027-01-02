package org.openwebmap.app.core.text

import org.openwebmap.app.core.api.visitParams
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.BikeType
import org.openwebmap.app.core.model.DEFAULT_HIKE_DIFFICULTY
import org.openwebmap.app.core.model.EV_RESERVE_PCT
import org.openwebmap.app.core.model.EV_START_PCT
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.SAC_LEVELS
import org.openwebmap.app.core.model.TRUCK_HEIGHT
import org.openwebmap.app.core.model.TRUCK_WEIGHT
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.WalkType
import org.openwebmap.app.core.model.anyVehicle
import org.openwebmap.app.core.outing.ApproachMode
import org.openwebmap.app.core.outing.OutingSettings
import org.openwebmap.app.core.place.isApproximate
import org.openwebmap.app.core.place.overtureParams
import java.net.URLEncoder
import java.time.Instant
import java.util.Locale

private fun enc(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

/**
 * A link to a place that the web app opens (its `?place=lon,lat&name=…&osm=n123`, see
 * apps/web/src/lib/url.ts), so a place shared from the phone works for anyone with a browser.
 */
fun placeLink(serverUrl: String, place: Place): String = buildString {
    append(serverUrl.trimEnd('/'))
    append("/?place=%.6f,%.6f".format(Locale.ROOT, place.lngLat.lon, place.lngLat.lat))
    if (!place.isPin) append("&name=").append(enc(place.name))
    if (isApproximate(place)) append("&approx=1")
    if (place.osmType != null && place.osmId != null) append("&osm=").append(place.osmType[0]).append(place.osmId)
    for ((key, value) in overtureParams(place)) append('&').append(key).append('=').append(enc(value))
}

/** What "Share" hands to other apps: name, address and the link (or a geo: URI without a server). */
fun placeShareText(serverUrl: String, place: Place): String {
    val where = if (serverUrl.isNotEmpty()) placeLink(serverUrl, place)
    else "geo:%.6f,%.6f".format(Locale.ROOT, place.lngLat.lat, place.lngLat.lon)
    return listOfNotNull(place.name.takeUnless { place.isPin }, place.address, where).joinToString("\n")
}

/** The web app's travel modes in its links (`mode=`). */
fun webMode(mode: TravelMode, transit: Boolean): String = if (transit) "transit" else when (mode) {
    TravelMode.CAR -> "auto"
    TravelMode.BIKE -> "bicycle"
    TravelMode.WALK -> "pedestrian"
}

private fun number(v: Double): String = if (v == Math.floor(v)) v.toLong().toString() else v.toString()

/**
 * The route options that change the route, so a shared wheelchair, truck or road-bike route
 * opens as one (web: url.ts `routeOptionParams`): `veh=truck&th=4&tw=18`, `bike=road`, `wc=1`,
 * `rent=1`, `reg=1`, `avoid=tolls,highways,ferries,planned`, `ev=400`, `eco=1`.
 */
fun routeOptionParams(o: RouteOptions, mode: String): List<Pair<String, String>> {
    val p = ArrayList<Pair<String, String>>()
    val car = mode == "auto"
    val avoid = listOfNotNull(
        "tolls".takeIf { car && o.avoidTolls },
        "highways".takeIf { car && o.avoidHighways },
        "ferries".takeIf { mode != "transit" && o.avoidFerries },
        "planned".takeIf { car && o.avoidPlanned },
    )
    if (car && o.vehicle != Vehicle.CAR) p += "veh" to o.vehicle.name.lowercase(Locale.ROOT)
    if (car && o.vehicle == Vehicle.TRUCK) {
        p += "th" to o.truckHeightM?.takeIf { it in TRUCK_HEIGHT }?.let(::number).orEmpty()
        p += "tw" to o.truckWeightT?.takeIf { it in TRUCK_WEIGHT }?.let(::number).orEmpty()
    }
    if (mode == "bicycle" && o.bikeType != BikeType.CITY) p += "bike" to o.bikeType.name.lowercase(Locale.ROOT)
    if ((mode == "pedestrian" || mode == "transit") && o.wheelchair) p += "wc" to "1"
    // a hike up to SAC T4: walk=hike&sac=4 (`sac` left out: the default)
    if (mode == "pedestrian" && !o.wheelchair && o.walkType == WalkType.HIKE) {
        p += "walk" to "hike"
        if (o.hikeDifficulty != DEFAULT_HIKE_DIFFICULTY) p += "sac" to o.hikeDifficulty.toString()
    }
    if (mode == "transit" && o.sharing) p += "rent" to "1"
    if (mode == "transit" && o.regionalOnly) p += "reg" to "1"
    if (mode == "transit" && o.bikeOnBoard) p += "bikes" to "1"
    if (mode == "transit" && o.parkRide) p += "pr" to "1"
    if (car && o.vehicle == Vehicle.CAR && o.evRangeKm > 0) {
        p += "ev" to o.evRangeKm.toString()
        // the stops in the link were planned with these
        val usual = RouteOptions()
        if (o.evStartPct != usual.evStartPct) p += "evs" to o.evStartPct.toString()
        if (o.evReservePct != usual.evReservePct) p += "evr" to o.evReservePct.toString()
    }
    if (car && o.vehicle != Vehicle.SCOOTER && o.eco) p += "eco" to "1"
    if (avoid.isNotEmpty()) p += "avoid" to avoid.joinToString(",")
    return p
}

/**
 * The route options of a shared trip over `base` (the device's own). Missing keys of the trip's
 * mode mean the defaults (the link was made with them), not this device's preferences: a plain
 * car link must not route a moped (web: url.ts `routeOptionsFrom`).
 */
fun routeOptionsFrom(params: Map<String, String>, mode: String, base: RouteOptions): RouteOptions {
    val avoid = params["avoid"].orEmpty().split(',').toSet()
    var o = base.copy(avoidFerries = "ferries" in avoid)
    if (mode == "auto") {
        val ev = params["ev"]?.toIntOrNull()
        val vehicle = Vehicle.entries.firstOrNull { it.name.lowercase(Locale.ROOT) == params["veh"] } ?: Vehicle.CAR
        val range = ev?.takeIf { it in 50..1000 } ?: 0
        // a link with another range is about another car: ours says nothing about its battery
        // (a truck's link has no range to compare)
        if (vehicle != o.vehicle || (vehicle == Vehicle.CAR && range != o.evRangeKm)) o = o.anyVehicle(vehicle)
        o = o.copy(
            vehicle = vehicle,
            avoidTolls = "tolls" in avoid,
            avoidHighways = "highways" in avoid,
            avoidPlanned = "planned" in avoid,
            evRangeKm = range,
            eco = vehicle != Vehicle.SCOOTER && params["eco"] == "1",
        )
        // Old links omitted the dimensions. An empty field explicitly asks for a correction.
        if (vehicle == Vehicle.TRUCK) o = o.copy(
            truckHeightM = if ("th" in params) params["th"]?.toDoubleOrNull()?.takeIf { it in TRUCK_HEIGHT } else o.truckHeightM,
            truckWeightT = if ("tw" in params) params["tw"]?.toDoubleOrNull()?.takeIf { it in TRUCK_WEIGHT } else o.truckWeightT,
        )
        if (o.evRangeKm > 0) {
            val usual = RouteOptions()
            o = o.copy(
                evStartPct = params["evs"]?.toIntOrNull()?.takeIf { it in EV_START_PCT } ?: usual.evStartPct,
                evReservePct = params["evr"]?.toIntOrNull()?.takeIf { it in EV_RESERVE_PCT } ?: usual.evReservePct,
            )
        }
    }
    if (mode == "bicycle") o = o.copy(bikeType = BikeType.entries.firstOrNull { it.name.lowercase(Locale.ROOT) == params["bike"] } ?: BikeType.CITY)
    if (mode == "pedestrian" || mode == "transit") o = o.copy(wheelchair = params["wc"] == "1")
    if (mode == "pedestrian") o = o.copy(walkType = if (params["walk"] == "hike") WalkType.HIKE else WalkType.WALK)
    // a plain walk says nothing about a hike's limit: the device's own stays
    if (mode == "pedestrian" && o.walkType == WalkType.HIKE) {
        o = o.copy(hikeDifficulty = params["sac"]?.toIntOrNull()?.takeIf { it in SAC_LEVELS } ?: DEFAULT_HIKE_DIFFICULTY)
    }
    if (mode == "transit") o = o.copy(
        sharing = params["rent"] == "1", regionalOnly = params["reg"] == "1",
        bikeOnBoard = params["bikes"] == "1", parkRide = params["pr"] == "1",
    )
    return o
}

/**
 * An Outing around a walk or bike trip in a link (web: url.ts `outingFrom`): `outing=transit|car|parkride`,
 * and where it starts when that isn't Home or the current location (`ofrom=lon,lat&oname=…`).
 */
fun outingFrom(params: Map<String, String>, mode: String): OutingSettings? {
    if (mode != "pedestrian" && mode != "bicycle") return null
    val approach = when (params["outing"]) {
        "transit" -> ApproachMode.TRANSIT
        "car" -> ApproachMode.CAR
        "parkride" -> ApproachMode.PARK_RIDE
        else -> return null
    }
    val xy = params["ofrom"]?.split(',')?.mapNotNull { it.trim().toDoubleOrNull() }
    val from = xy?.takeIf { it.size == 2 && it[0] in -180.0..180.0 && it[1] in -90.0..90.0 }?.let {
        Place(id = "pin:${params["ofrom"]}", name = params["oname"]?.take(120)?.ifBlank { null } ?: "%.5f, %.5f".format(Locale.ROOT, it[1], it[0]), lngLat = LngLat(it[0], it[1]), isPin = true)
    }
    return OutingSettings(approach, from)
}

/**
 * A link to a trip that the web app opens (its `?dir=lon,lat;lon,lat&names=A|B&mode=auto…`, see
 * apps/web/src/lib/url.ts `urlFromState`). `stops`: start, stops on the way, destination; null
 * (or "my location") for the device's position, which the link leaves empty for whoever opens it.
 */
fun directionsLink(
    serverUrl: String,
    stops: List<Place?>,
    mode: TravelMode,
    transit: Boolean,
    options: RouteOptions,
    timeMs: Long? = null,
    arriveBy: Boolean = false,
    /** An Outing around a walk or ride (web: url.ts `outing`); its start only when one was chosen, never Home. */
    outing: OutingSettings? = null,
): String {
    val m = webMode(mode, transit)
    val q = ArrayList<Pair<String, String>>()
    q += "dir" to stops.joinToString(";") { w ->
        if (w == null || w.isMyLocation) "" else "%.6f,%.6f".format(Locale.ROOT, w.lngLat.lon, w.lngLat.lat)
    }
    // Web: lib/tripNames.ts. Leave one slot per stop even for older readers.
    val names = stops.map { w -> if (w == null || w.isMyLocation) "" else w.name }
    val needsEscape = names.any { '|' in it }
    q += "names" to names.joinToString("|") {
        if (needsEscape) it.replace("%", "%25").replace("|", "%7C") else it
    }
    if (needsEscape) q += "nameEsc" to "1"
    val approximate = stops.indices.filter { stops[it]?.let(::isApproximate) == true }
    if (approximate.isNotEmpty()) q += "approx" to approximate.joinToString(",")
    val charging = stops.indices.filter { i -> i > 0 && i < stops.size - 1 && stops[i]?.category == "amenity=charging_station" }
    if (charging.isNotEmpty()) {
        q += "chg" to charging.joinToString(",")
        val powers = charging.map { i -> stops[i]?.charger?.let { "${it.source}:${number(it.powerKw)}" }.orEmpty() }
        if (powers.any { it.isNotEmpty() }) q += "chgKw" to powers.joinToString(",")
    }
    q += visitParams(stops.map { it?.visit })
    q += "mode" to m
    q += routeOptionParams(options, m)
    val withOuting = outing?.takeIf { m == "pedestrian" || m == "bicycle" }
    if (withOuting != null) {
        q += "outing" to withOuting.approach.name.lowercase().replace("_", "")
        withOuting.from?.takeIf { !it.isMyLocation }?.let {
            q += "ofrom" to "%.6f,%.6f".format(Locale.ROOT, it.lngLat.lon, it.lngLat.lat)
            q += "oname" to it.name
        }
    }
    if (m == "transit" || m == "auto" || withOuting != null) {
        timeMs?.let { q += "at" to Instant.ofEpochMilli(it).toString() }
        if (arriveBy && timeMs != null) q += "arrive" to "1"
    }
    return serverUrl.trimEnd('/') + "/?" + q.joinToString("&") { (k, v) -> "$k=${enc(v)}" }
}
