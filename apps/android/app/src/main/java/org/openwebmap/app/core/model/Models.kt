package org.openwebmap.app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import org.openwebmap.app.core.api.PhoneTrace
import org.openwebmap.app.core.api.TransitFilters
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat

/** A place shown in the UI (search result, POI, dropped pin, ...). Same fields as the web app's. */
@Serializable
data class Place(
    val id: String,
    val name: String,
    val lngLat: LngLat,
    /** One-line address / context, e.g. "Hauptstraße 5, 10115 Berlin". */
    val address: String? = null,
    /** OSM main tag, e.g. "amenity=restaurant". */
    val category: String? = null,
    /** Other tags the same object was found under (nearby search: a museum that is an attraction). */
    val otherCategories: List<String> = emptyList(),
    /** "node", "way" or "relation" with `osmId`. */
    val osmType: String? = null,
    val osmId: Long? = null,
    val tags: Map<String, String> = emptyMap(),
    /** west, south, east, north for areas like cities. */
    val bbox: List<Double>? = null,
    /** Coordinates the user picked, not a known place. */
    val isPin: Boolean = false,
    val isMyLocation: Boolean = false,
    /** Photon result type: house, street, city, district, county, state, country, other … */
    val kind: String? = null,
    /** ISO country code, lower case ("de"). */
    val country: String? = null,
    /** The state, as the search names it, where the public holidays depend on it (Germany). */
    val state: String? = null,
    /** The town it is in, as the search named it (open reviews often name it: "Rijksmuseum Amsterdam"). */
    val city: String? = null,
    /** The geocoder's address in parts (the card puts a better one in its place: core/place/CardAddress.kt). */
    val addr: PlaceAddr? = null,
    /** The map's default name when the displayed name is a translation. */
    val localName: String? = null,
    /** An address's street in the other languages, only of a search result (web: `Place.streetNames`). */
    @Transient val streetNames: List<String> = emptyList(),
    /** Its abbreviations and official names, only of a search result (web: `Place.otherNames`). */
    @Transient val otherNames: List<String> = emptyList(),
    /** Only for a waypoint added by the EV planner, never part of a saved place. */
    @Transient val plannedChargingMinutes: Int = 0,
    /** Power and its publisher for a charging stop, including one in a trip link. */
    @Transient val charger: Charger? = null,
    /** Dated register details stay with the nearby list and card only. */
    @Transient val facility: org.openwebmap.app.core.api.Facility? = null,
    /** Only for a stop of a trip, never part of a saved place (core/api/Visits.kt). */
    @Transient val visit: Visit? = null,
    /** The coordinates are only a rough hint, even if the file also supplied an address. */
    val approximate: Boolean = false,
) {
    val bounds: BBox?
        get() = bbox?.takeIf { it.size == 4 }?.let { BBox(it[0], it[1], it[2], it[3]) }

    /** What charging there adds to the trip: nothing where the driver set how long they stay. */
    val chargingMinutes: Int get() = if (visit?.stayMin == null) plannedChargingMinutes else 0
}

data class Charger(val source: String, val powerKw: Double)

/** How long a trip stays at a stop, and its times there (web: directions/visits.ts `Visit`). */
data class Visit(
    val stayMin: Int? = null,
    /** Not leaving before (epoch ms). */
    val leaveAfter: Long? = null,
    /** To be there by (epoch ms). */
    val arriveBy: Long? = null,
) {
    /** It has a time on the clock: the order of the stops matters then. */
    val isFixed: Boolean get() = leaveAfter != null || arriveBy != null
}

/** The longest stay to choose: a day. */
const val MAX_STAY_MIN = 24 * 60

/** The geocoder's address of a place in parts (web: `Place.addr`). */
@Serializable
data class PlaceAddr(
    val street: String? = null,
    val housenumber: String? = null,
    val postcode: String? = null,
    val city: String? = null,
)

enum class PlaceLabel { HOME, WORK }

/** A saved place with what the user added to it (stored on this device only). */
@Serializable
data class SavedPlace(
    val place: Place,
    val label: PlaceLabel? = null,
    /** A private note. */
    val note: String? = null,
    /** Name of the user's list ("Holiday 2027"); null = on no list. All of them: `lists`. */
    val list: String? = null,
    /** The further lists of a place that is on several (Lists.kt). */
    val moreLists: List<String> = emptyList(),
    /** The user's own word for the place ("Mum", "🏋️ Gym") instead of `label`: one or the other. */
    val ownLabel: String? = null,
)

/** Modes Valhalla routes (street network); `costing` is Valhalla's name. */
enum class TravelMode(val costing: String) {
    CAR("auto"),
    BIKE("bicycle"),
    WALK("pedestrian"),
    ;

    /** Live traffic, speed limits and traffic reports apply. */
    val motorised: Boolean get() = this == CAR
}

/** What drives on the car tab (web: valhalla.ts `Vehicle`); `costing` is Valhalla's name. */
enum class Vehicle(val costing: String) {
    CAR("auto"),
    MOTORCYCLE("motorcycle"),
    SCOOTER("motor_scooter"),
    TRUCK("truck"),
    ;

    /** Setting top_speed to 100 would raise the moped's default of 45 km/h. */
    val supportsEco: Boolean get() = this == CAR || this == MOTORCYCLE
}

/** The bike's kind, for Valhalla's `bicycle_type` and speed (web: valhalla.ts `BikeType`). */
enum class BikeType { CITY, ROAD, MOUNTAIN, EBIKE }

/** On foot: a walk keeps to plain paths (SAC T1 at most), a hike takes mountain paths too (web: hiking.ts). */
enum class WalkType { WALK, HIKE }

/** Hardest path a hike may use, on the SAC hiking scale: 1 = T1 hiking … 6 = T6 difficult alpine hiking. */
val SAC_LEVELS = 1..6
const val DEFAULT_HIKE_DIFFICULTY = 3

val TRUCK_HEIGHT = 1.5..5.0
val TRUCK_WEIGHT = 2.0..60.0

@Serializable
data class RouteOptions(
    val avoidTolls: Boolean = false,
    val avoidHighways: Boolean = false,
    val avoidFerries: Boolean = false,
    val vehicle: Vehicle = Vehicle.CAR,
    /** Truck dimensions. Null means a shared trip needs a correction. */
    val truckHeightM: Double? = 4.0,
    val truckWeightT: Double? = 18.0,
    val bikeType: BikeType = BikeType.CITY,
    val walkType: WalkType = WalkType.WALK,
    /** Hike only: the hardest SAC level allowed (`SAC_LEVELS`). */
    val hikeDifficulty: Int = DEFAULT_HIKE_DIFFICULTY,
    /** Car: at most 100 km/h, which saves fuel (or battery) on motorways. */
    val eco: Boolean = false,
    /** Personal speeds in km/h, kept on this device (never part of shared links). */
    val speeds: Map<TravelMode, Double> = emptyMap(),
    /** Car: an electric car's range on a full battery in km (0 = not electric). */
    val evRangeKm: Int = 0,
    /** Percent in its battery at the start: today's, so not remembered once the app is closed. */
    @kotlinx.serialization.Transient val evStartPct: Int = 100,
    /** Percent that must be left at every charger and at the destination. */
    val evReservePct: Int = 20,
    /** Of the chosen own vehicle (`OwnVehicle`), never part of shared links: 0 = not known. */
    val evBatteryKwh: Double = 0.0,
    /** Its fastest charging. */
    val evMaxKw: Double = 0.0,
    /** CCS is the plug every electric car sold in Europe takes. */
    val evPlugs: Set<EvPlug> = setOf(EvPlug.CCS),
    /** The id of the own vehicle these options came from ("": any). */
    val ownVehicle: String = "",
    /** On a car trip planned ahead: route around closures scheduled for that time. */
    val avoidPlanned: Boolean = false,
    /** Public transport: shared bikes, scooters and cars (GBFS) before, after or instead of the connections. */
    val sharing: Boolean = false,
    /**
     * Public transport: one's own bike along, only on trips that carry bikes (where a feed
     * doesn't say: by class of transport, docs/data-sources/transit.md#bikes).
     */
    val bikeOnBoard: Boolean = false,
    /**
     * Public transport: drive to a park-and-ride car park first (OSM park_ride), park and go on
     * by public transport; docs/data-sources/transit.md#park-and-ride.
     */
    val parkRide: Boolean = false,
    val transitFilters: TransitFilters = TransitFilters(),
    /**
     * Walking routes for a wheelchair (and step-free walks in public transport plans). Kept in
     * the settings as `Prefs.wheelchair`, which predates the route options: filled in from it.
     */
    @kotlinx.serialization.Transient val wheelchair: Boolean = false,
    /** Local and regional transport only. Like wheelchair, stored separately in Prefs. */
    @kotlinx.serialization.Transient val regionalOnly: Boolean = false,
) {
    val invalidTruck: Boolean
        get() = vehicle == Vehicle.TRUCK &&
            (truckHeightM == null || truckHeightM !in TRUCK_HEIGHT || truckWeightT == null || truckWeightT !in TRUCK_WEIGHT)

    fun speedRange(mode: TravelMode): IntRange? = when (mode) {
        TravelMode.CAR -> if (vehicle == Vehicle.CAR && !eco) 60..250 else null
        TravelMode.BIKE -> 5..60
        TravelMode.WALK -> if (wheelchair) null else 1..25
    }

    fun routeSpeed(mode: TravelMode): Double? {
        val range = speedRange(mode) ?: return null
        return speeds[mode]?.takeIf { it >= range.first && it <= range.last }
    }

    fun withBatteryOf(o: RouteOptions) = copy(
        evRangeKm = o.evRangeKm, evStartPct = o.evStartPct, evReservePct = o.evReservePct, evBatteryKwh = o.evBatteryKwh,
        evMaxKw = o.evMaxKw, evPlugs = o.evPlugs, ownVehicle = o.ownVehicle, wheelchair = o.wheelchair,
    )

    /** An electric car (its energy in kWh, charging stops when the range doesn't do). */
    val electric: Boolean get() = vehicle == Vehicle.CAR && evRangeKm > 0
}

/** Steps of five: nobody knows their battery better. The links take the same ones (web: valhalla.ts). */
val EV_START_PCT = 10..100 step 5
val EV_RESERVE_PCT = 5..50 step 5

/** Exit sign of a maneuver ("Exit 16 · A 3 · Oberhausen / Frankfurt"). */
data class ManeuverSign(
    val exitNumber: String? = null,
    val branch: List<String> = emptyList(),
    val toward: List<String> = emptyList(),
    /** Name of the junction/exit ("Kreuz Köln-Ost"). */
    val name: String? = null,
)

data class Maneuver(
    /** Valhalla's TripLeg.Maneuver.Type. */
    val type: Int,
    val instruction: String,
    /** Arrival at a stop on the way (1 = the first stop); the trip goes on from there. */
    val stop: Int? = null,
    val verbalPre: String? = null,
    val verbalAlert: String? = null,
    val streetNames: List<String> = emptyList(),
    val lengthM: Double,
    val timeS: Double,
    val beginShapeIndex: Int,
    val endShapeIndex: Int,
    val roundaboutExit: Int? = null,
    /** Where people drive on the left: roundabouts go clockwise. */
    val driveOnLeft: Boolean = false,
    val sign: ManeuverSign? = null,
    /** On a motorway (Valhalla's `highway`). */
    val highway: Boolean = false,
) {
    val isArrival: Boolean get() = type == 4 || type == 5 || type == 6
}

/** A recorded line, or the numbered junctions to route through in order (web: FollowedTrack). */
data class FollowedTrack(val points: List<LngLat>, val junctions: Boolean = false)

data class Route(
    val id: String,
    val mode: TravelMode,
    /** Valhalla's costing it was computed with (a truck's, a scooter's), for the requests after. */
    val costing: String = mode.costing,
    val shape: List<LngLat>,
    val maneuvers: List<Maneuver>,
    val lengthM: Double,
    val timeS: Double,
    /** Duration without live traffic, if it could be computed (cars). */
    val baselineTimeS: Double? = null,
    val hasToll: Boolean = false,
    val hasHighway: Boolean = false,
    val hasFerry: Boolean = false,
    val crossesBorder: Boolean = false,
    /** The countries it goes through ("de"); empty when the router doesn't say. */
    val countries: Set<String> = emptySet(),
    /** On a route through several: where its roads with names in other alphabets are. */
    val roadCountries: Map<String, String> = emptyMap(),
    /** Where the signs say miles per hour: stretches of the shape's segments. */
    val mph: List<IntRange> = emptyList(),
    /** The most important street names along the route, for "via ..." labels. */
    val via: List<String> = emptyList(),
    /** Metres along each named road ("B31" → 21000), to tell similar routes apart. */
    val roads: Map<String, Double> = emptyMap(),
    /**
     * Part of the route is closed to cars right now (a pedestrian zone with delivery hours):
     * this is the route outside those hours. Shown with a warning, never taken by itself.
     */
    val timeRestricted: Boolean = false,
    /**
     * No way round a live closure (a road closed for roadworks, the only one to the
     * destination): this route passes it. Shown with a warning, never taken by itself.
     */
    val passesClosure: Boolean = false,
    /** Some feeds had not reached the router when it chose these roads. */
    val trafficIncomplete: Boolean = false,
    /** A live closure on the usual route, confirmed by routing again with closures ignored. */
    val avoidedClosure: TrafficEvent? = null,
    /**
     * The stops (their indexes) no car gets to, which the route reaches on a road nearby: so do
     * its alternatives.
     */
    val nearbyStops: List<Int> = emptyList(),
    /** Ends where avoiding steps needed an adjacent path. The entrance or floor may differ. */
    val wheelchairEnds: List<Int> = emptyList(),
    /** How many stretches of busy road without a sidewalk a walk keeps: its alternatives take no more. */
    val busyRoads: Int = 0,
    /**
     * The phone's own router answered (a downloaded region, see `RoutingHttp`): the times are
     * without live traffic, and closures are not known to it.
     */
    val onPhone: Boolean = false,
    /** A ride found on the phone checks its hiking grades against the same downloaded graph. */
    internal val bikeTrace: PhoneTrace? = null,
    /** The heights along the route (bike and walking previews), where the router has them. */
    val elevation: ElevationProfile? = null,
    /** Departure (epoch ms) of a car trip planned ahead; null = leaving now. */
    val departAt: Long? = null,
    /** The driving intervals of a planned route, excluding time at stops. */
    val plannedLegs: List<PlannedLeg> = emptyList(),
    /** Planned ahead with "route around planned closures": how many it avoids. */
    val plannedAvoided: Int? = null,
    /** Those closures can't be avoided (the only way in): this is the normal route. */
    val plannedImpossible: Boolean = false,
    /** Part of the route's schedule couldn't be looked up: closures there may be missing. */
    val plannedIncomplete: Boolean = false,
    /** Don't compare times if a stretch could not be timed at the personal speed. */
    val speedIncomplete: Boolean = false,
    /** Before choosing a different road to distinguish this label from an earlier route's. */
    internal val originalVia: List<String>? = null,
    /** Travel seconds from each waypoint to the next, in order. A missing time keeps its slot. */
    val legTimesS: List<Double?> = emptyList(),
) {
    /** Seconds the live traffic costs on this route, if known and worth saying (≥ 1 min). */
    val trafficDelayS: Double?
        get() = baselineTimeS?.let { timeS - it }?.takeIf { it >= 60 }
}

/** Through [endIndex] of the route shape, from departure to arrival (epoch ms). */
data class PlannedLeg(val endIndex: Int, val leave: Long, val arrive: Long)

/** Heights along a route, sampled every 30 m and at each stop, with what there is to climb. */
data class ElevationProfile(val distancesM: List<Double>, val heightsM: List<Double>, val ascentM: Int, val descentM: Int) {
    /** Switch samples at their midpoint, even where an interval ends early at a stop. */
    fun nearestSample(distanceM: Double): Int {
        var lo = 0
        var hi = distancesM.lastIndex
        while (lo < hi) {
            val mid = (lo + hi) ushr 1
            if (distanceM < (distancesM[mid] + distancesM[mid + 1]) / 2) hi = mid else lo = mid + 1
        }
        return lo
    }
}

/** A position from the device (or the simulation). */
data class Fix(
    val lngLat: LngLat,
    val speedMps: Double? = null,
    val accuracyM: Double? = null,
    /** Direction of travel, when the device knows it. */
    val bearingDeg: Double? = null,
    /**
     * When the device took it, on its monotonic clock in milliseconds (Android's
     * `elapsedRealtime`). Null: taken now (the simulation, tests).
     */
    val elapsedMs: Long? = null,
)

enum class TrafficEventKind { CLOSURE, ROADWORKS, JAM, SLOW_TRAFFIC, ACCIDENT, HAZARD, OTHER }

sealed interface EventGeometry {
    data class Point(val at: LngLat) : EventGeometry
    data class Line(val coordinates: List<LngLat>) : EventGeometry

    val points: List<LngLat>
        get() = when (this) {
            is Point -> listOf(at)
            is Line -> coordinates
        }
}

/** A traffic report (closure, roadworks, jam warning, ...): the traffic API's `TrafficEvent`. */
data class TrafficEvent(
    val id: String,
    val source: String,
    val kind: TrafficEventKind,
    val title: String,
    val description: List<String> = emptyList(),
    val road: String? = null,
    val direction: String? = null,
    val startsAt: String? = null,
    val endsAt: String? = null,
    val active: Boolean = true,
    /** Fully blocks the road and is applied as a closure in routing. */
    val blocking: Boolean = false,
    val delayMinutes: Int? = null,
    /** Language-neutral codes of feeds that send no texts (NDW): translated by the app. */
    val measure: String? = null,
    val cause: String? = null,
    val rampOnly: Boolean = false,
    val updatedAt: String? = null,
    val geometry: EventGeometry,
    /** The router applies it (a closure in force then), not a report only shown. */
    val routable: Boolean = false,
    /** A long-term closure the router avoids where it can, not a closure it applies. */
    val penalized: Boolean = false,
    /** Not matched onto the road network yet: routes may still use the road. */
    val notPlaced: Boolean = false,
    val averageSpeedKph: Int? = null,
    val maxSpeedKph: Int? = null,
    /** A recommendation, not mandatory. */
    val advisory: Boolean = false,
    /** The road it closes, each directed stretch as a polyline6 (`packages/shared` `TrafficEvent.closedRoads`). */
    val closedRoads: List<String> = emptyList(),
    /** [closedRoads] is a ferry crossing that isn't running, not a road. */
    val ferry: Boolean = false,
)

/** How busy a stretch of a car route is now (for colouring the route line). */
enum class CongestionLevel { MODERATE, SLOW, JAM }

data class CongestionSpan(val level: CongestionLevel, val coordinates: List<LngLat>)

/** Speed limit on a stretch of the route, in metres along it; `kph` null = no limit. */
data class SpeedLimitSpan(val fromM: Double, val toM: Double, val kph: Int?, val mph: Boolean? = null)

/** One tunnel edge on the matched route. A tunnel can cross several edges or chunks. */
data class TunnelEdge(val fromM: Double, val toM: Double, val kph: Int?)

/**
 * A lane before a maneuver (Valhalla's OSRM-format `intersections[].lanes`; web:
 * directions/routeDetails.ts `Lane`). `indications`: "left", "straight", "slight right" …
 * `driveOnLeft`: where people drive on the left, a U-turn goes to the right.
 */
data class Lane(
    val indications: List<String>,
    val valid: Boolean,
    val validIndication: String? = null,
    val driveOnLeft: Boolean = false,
) {
    /** The arrow to draw: the indication that applies to a lane to take, else its first (web: `laneIcon`). */
    val arrow: String
        get() = (validIndication?.takeIf { valid } ?: indications.firstOrNull() ?: "straight").let {
            if (it in LANE_ARROWS) it else "straight"
        }
}

/** The arrows lanes are drawn with; anything else ("none", "merge to left") is drawn straight. */
val LANE_ARROWS = setOf("left", "right", "slight left", "slight right", "sharp left", "sharp right", "uturn", "straight")
