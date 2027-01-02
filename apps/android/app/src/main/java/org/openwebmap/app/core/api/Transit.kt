package org.openwebmap.app.core.api

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.inClosedArea
import org.openwebmap.app.core.geo.servedRegion
import org.openwebmap.app.core.model.Place
import java.net.URLEncoder
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.util.Locale
import kotlin.math.pow
import kotlin.math.roundToInt

/*
 * Public transport: the transit service's plans and departure boards (/api/transit, MOTIS'
 * API behind it, ADR 0012). A port of the web app's transit/motis.ts: the same parsing, the
 * same questions.
 */

// ---- MOTIS' answer -----------------------------------------------------------------------

@Serializable
internal data class MotisPlace(
    val name: String = "",
    val stopId: String? = null,
    val parentId: String? = null,
    val lat: Double = 0.0,
    val lon: Double = 0.0,
    val arrival: String? = null,
    val departure: String? = null,
    val scheduledArrival: String? = null,
    val scheduledDeparture: String? = null,
    val arrivalTimestampReason: String? = null,
    val departureTimestampReason: String? = null,
    val scheduledTrack: String? = null,
    val track: String? = null,
    val description: String? = null,
    val cancelled: Boolean? = null,
    /** Set by our transit service: about boarding or alighting here. */
    val notices: List<MotisNotice>? = null,
)

@Serializable
internal data class MotisAlert(val headerText: String? = null, val descriptionText: String? = null)

/** MOTIS' alerts that apply then, each once, as plain text: set by our transit service (apps/transit/src/notices.ts). */
@Serializable
internal data class MotisNotice(
    val title: String = "",
    val text: String? = null,
    val from: String? = null,
    val until: String? = null,
    val general: Boolean = false,
)

@Serializable
internal data class MotisGeometry(val points: String = "", val precision: Int = 6)

@Serializable
internal data class MotisRental(
    val providerId: String? = null,
    val systemName: String? = null,
    val formFactor: String? = null,
    val propulsionType: String? = null,
    val fromStationName: String? = null,
    val rentalUriWeb: String? = null,
    val url: String? = null,
    val credit: JsonElement? = null,
)

@Serializable
internal data class MotisName(val name: String = "")

@Serializable
internal data class MotisLeg(
    val mode: String = "",
    val from: MotisPlace = MotisPlace(),
    val to: MotisPlace = MotisPlace(),
    val duration: Double = 0.0,
    val startTime: String = "",
    val endTime: String = "",
    val scheduledStartTime: String = "",
    val scheduledEndTime: String = "",
    val realTime: Boolean = false,
    val distance: Double? = null,
    val interlineWithPreviousLeg: Boolean? = null,
    val headsign: String? = null,
    val tripTo: MotisName? = null,
    val routeColor: String? = null,
    val routeTextColor: String? = null,
    val agencyName: String? = null,
    val tripId: String? = null,
    val routeLongName: String? = null,
    val routeShortName: String? = null,
    val tripShortName: String? = null,
    val displayName: String? = null,
    /** Second-class forecast for the section leaving the boarding stop. */
    val secondClassDepartureForecast: String? = null,
    val cancelled: Boolean? = null,
    val intermediateStops: List<MotisPlace>? = null,
    val legGeometry: MotisGeometry = MotisGeometry(),
    val notices: List<MotisNotice>? = null,
    /** Only from a transit service that doesn't send `notices` yet. */
    val alerts: List<MotisAlert>? = null,
    val rental: MotisRental? = null,
    /** Set by our transit service on walks of a step-free plan (apps/transit/src/plan.ts). */
    val steps: Boolean? = null,
    val stepsUnchecked: Boolean? = null,
    val nearbyExit: String? = null,
    val ifMissed: MotisIfMissed? = null,
)

/** Set by our transit service (`missedChanges`, apps/transit/src/changes.ts). */
@Serializable
internal data class MotisIfMissed(val risky: Boolean = false, val stranded: String? = null, val itinerary: MotisItinerary? = null)

@Serializable
internal data class MotisItinerary(
    val duration: Double = 0.0,
    val startTime: String = "",
    val endTime: String = "",
    val transfers: Int = 0,
    val legs: List<MotisLeg> = emptyList(),
    /** Set by our transit service: the one to suggest, all things weighed. */
    val recommended: Boolean = false,
)

@Serializable
internal data class MotisPlanResponse(
    val itineraries: List<MotisItinerary> = emptyList(),
    val direct: List<MotisItinerary> = emptyList(),
    val previousPageCursor: String? = null,
    val nextPageCursor: String? = null,
    /** Ours (`chances`): the id to ask `/v6/chances` with, once. */
    val chancesId: String? = null,
    val noTimetable: MotisNoTimetable? = null,
    /** Read apart ([creditsOf]): credits this app can't read must not cost the answer. */
    val credits: JsonElement? = null,
)

/** Ours: how sure the arrivals of a plan's `itineraries` are, in their order. */
@Serializable
internal data class MotisChancesResponse(val trips: List<MotisTripChances> = emptyList())

@Serializable
internal data class MotisTripChances(val chances: MotisChances? = null, val recommended: Boolean = false)

@Serializable
internal data class MotisChances(val likely: String, val sure: String? = null, val inTime: Double? = null, val guessed: Boolean = false)

@Serializable
internal data class MotisStopTime(
    val place: MotisPlace = MotisPlace(),
    val mode: String = "",
    val realTime: Boolean = false,
    val headsign: String = "",
    val tripFrom: MotisName? = null,
    val tripTo: MotisName? = null,
    val routeColor: String? = null,
    val routeTextColor: String? = null,
    val routeShortName: String? = null,
    val tripShortName: String? = null,
    val displayName: String? = null,
    val tripId: String = "",
    val cancelled: Boolean = false,
    val tripCancelled: Boolean = false,
    val notices: List<MotisNotice>? = null,
)

@Serializable
internal data class MotisStopTimesResponse(
    val stopTimes: List<MotisStopTime> = emptyList(),
    val place: MotisPlace = MotisPlace(),
    val noTimetable: MotisNoTimetable? = null,
    val credits: JsonElement? = null,
)

@Serializable
internal data class MotisNoTimetable(val from: String = "", val partly: Boolean = false)

// ---- What the app shows ------------------------------------------------------------------

enum class VehicleKind { TRAIN, SUBWAY, TRAM, BUS, FERRY, PLANE, CABLE }

enum class LegKind { WALK, TRANSIT, BIKE, CAR, RENTAL }

/** A service notice of the operator, in its words. */
data class TransitNotice(
    val title: String,
    val text: String? = null,
    /** When it applies, epoch ms; no `until`: until further notice. */
    val from: Long? = null,
    val until: Long? = null,
    /** About many lines, not about this ride. */
    val general: Boolean = false,
)

data class TransitStop(
    val name: String,
    val lngLat: LngLat,
    val stopId: String? = null,
    /** Platform as on the signs. */
    val track: String? = null,
    /** It is not the planned platform. */
    val trackChanged: Boolean = false,
    val cancelled: Boolean = false,
    /** Departure (or arrival) there, epoch ms. */
    val time: Long? = null,
    /** Station containing this platform, when the timetable supplies one. */
    val parentId: String? = null,
    /** Only about boarding or alighting here ("tram 26 doesn't stop here"). */
    val notices: List<TransitNotice> = emptyList(),
)

enum class SeatForecast { MANY_SEATS, FEW_SEATS, STANDING_ONLY }

/** What happens when the change to a ride fails. */
data class IfMissed(
    /** Alone or with the trip's others it is likely to cost much time: said in the list too. */
    val risky: Boolean,
    /** The way on to the destination, by any line. None: there is no other within a day. */
    val trip: TransitItinerary?,
    /** Nobody gets there in time any more (apps/transit/src/changes.ts has the rule). */
    val stranded: Stranded? = null,
)

/** Not before midnight any more; planned for the night (0:00 to 5:00) and an hour later or more. */
enum class Stranded { MIDNIGHT, NIGHT }

/** The run of a ride and the planned times on it (epoch ms), to ask how it goes now (LiveTrip.kt). */
data class Run(val id: String, val start: Long, val end: Long)

data class TransitLeg(
    val kind: LegKind,
    val from: TransitStop,
    val to: TransitStop,
    /** Expected times, epoch ms. */
    val start: Long,
    val end: Long,
    val realTime: Boolean,
    val durationS: Double,
    val shape: List<LngLat>,
    val distanceM: Double? = null,
    /** Whether that end's time is live, where MOTIS says so: `realTime` is about either of them. */
    val departureLive: Boolean? = null,
    val arrivalLive: Boolean? = null,
    /** A shared bike or scooter: whose it is and where it stands. */
    val rentalSystem: String? = null,
    val rentalStation: String? = null,
    /** GBFS form factor: BICYCLE, SCOOTER_STANDING, MOPED, CAR … */
    val rentalFormFactor: String? = null,
    val rentalElectric: Boolean = false,
    /** The operator's page for renting it (https only). */
    val rentalUrl: String? = null,
    /** Whom to name for its data, if the server says. */
    val rentalCredit: Credit? = null,
    val vehicle: VehicleKind? = null,
    /** MOTIS' class of the line (rides): which tickets cover it (fares.rs). */
    val mode: String? = null,
    val possibleOnCall: Boolean = false,
    val run: Run? = null,
    val departureDelayMin: Int? = null,
    val arrivalDelayMin: Int? = null,
    /** "RE 1", "S 6", "ICE 104", "132". */
    val line: String? = null,
    val headsign: String? = null,
    val agency: String? = null,
    /** "#rrggbb" of the line, and a text colour that can be read on it. */
    val color: String? = null,
    val textColor: String? = null,
    /** The same vehicle goes on under another line number: stay on. */
    val stayOn: Boolean = false,
    val intermediateStops: List<TransitStop> = emptyList(),
    val cancelled: Boolean = false,
    val notices: List<TransitNotice> = emptyList(),
    /** A walk with steps or an escalator: no step-free way (wheelchair) was found. */
    val steps: Boolean = false,
    /** A walk that couldn't be checked for steps (wheelchair). */
    val stepsUnchecked: Boolean = false,
    /** A station exit near the final walk, in the timetable's language. */
    val nearbyExit: String? = null,
    val secondClassDepartureForecast: SeatForecast? = null,
    val ifMissed: IfMissed? = null,
    /** The ride by the timetable, to ask how it does now (Following.kt). */
    val ride: RideIds? = null,
)

/** When one gets there, whatever happens to the changes (web: motis.ts `Chances`). Epoch ms. */
data class Chances(
    /** There by then in half of the cases. */
    val likely: Long,
    /** There by then in 95 of 100. None: that can't be said. */
    val sure: Long? = null,
    /** To be there by a time: the chance of it, 0 to 1. */
    val inTime: Double? = null,
    /** Delays aren't measured for all of it. */
    val guessed: Boolean = false,
)

/** What counts as sure. */
const val SURE = 0.95

data class TripChances(val chances: Chances?, val recommended: Boolean, val rated: Rated? = null)

/** When a way and their own trip (null: there is none) were to end when its chances were worked out (Following.kt). */
data class Rated(val end: Long, val own: Long?)

/** What to ask for the chances of a plan's trips with, and their ids in the service's order. */
data class ChancesToAsk(val id: String, val trips: List<String>)

data class TransitItinerary(
    val id: String,
    val start: Long,
    val end: Long,
    val durationS: Double,
    val transfers: Int,
    val legs: List<TransitLeg>,
    /** Any leg has realtime data. */
    val realTime: Boolean,
    val cancelled: Boolean,
    /** The service suggests this one: soon there, few changes, little lost if one fails. */
    val recommended: Boolean = false,
    /** How sure the arrival is; null while it is being worked out too ([chancesAsked]). */
    val chances: Chances? = null,
    /** The id it was asked for with ([ChancesToAsk]), until there is an answer. */
    val chancesAsked: String? = null,
    /** Found with walks of up to 45 min to and from the stops. */
    val longWalk: Boolean = false,
)

/** Stops whose timetable has ended: nobody knows what still runs (apps/transit/src/ended.ts). */
data class NoTimetable(
    /** The first day without one. */
    val from: LocalDate,
    /** Other departures are there. */
    val partly: Boolean = false,
)

data class TransitPlan(
    val itineraries: List<TransitItinerary>,
    /** Walking the whole way (if MOTIS found that reasonable). */
    val walk: TransitItinerary? = null,
    val earlierCursor: String? = null,
    val laterCursor: String? = null,
    val chances: ChancesToAsk? = null,
    /** Around the start or the destination. */
    val noTimetable: NoTimetable? = null,
) {
    val groups by lazy { departureGroups(itineraries) }

    /** With how sure its arrivals are, once that is there (web: state.tsx `chancesLoaded`). */
    fun withChances(asked: ChancesToAsk, trips: Map<String, TripChances>, second: Boolean = false): TransitPlan {
        val suggests = trips.values.any { it.recommended }
        val known = itineraries.map {
            // (not the same train of a search with another time, or one with the option off)
            if (it.chancesAsked != asked.id) return@map it
            val found = trips[it.id]
            it.copy(chances = found?.chances, chancesAsked = null, recommended = if (suggests) found?.recommended == true else it.recommended)
        }
        // (a list that comes later leaves the first one's suggestion alone)
        return copy(itineraries = if (second) known else suggestInTime(isWalkAsQuick, known))
    }

    /** Walking the whole way takes no longer than any connection. */
    private val isWalkAsQuick get() = walk != null && itineraries.all { it.durationS >= walk.durationS }

    /** To be there by a time: there are earlier connections, and none here is sure to be in time. */
    val noneInTime: Boolean
        get() {
            val inTime = itineraries.mapNotNull { it.chances?.inTime }
            return earlierCursor != null && inTime.isNotEmpty() && inTime.all { it < SURE } && !isWalkAsQuick && itineraries.none { it.chancesAsked != null }
        }
}

/**
 * To be there by a time: the last one to leave that is there in time in 95 of 100 cases, or the
 * surest, of all pages (the service, which has the same rule, only knows the first).
 */
private fun suggestInTime(isWalkAsQuick: Boolean, all: List<TransitItinerary>): List<TransitItinerary> {
    fun chance(it: TransitItinerary) = if (it.cancelled) 0.0 else it.chances?.inTime ?: 0.0
    // (nor does it suggest one where walking is as quick)
    if (isWalkAsQuick || all.none { chance(it) > 0 }) return all
    val top = all.filter { chance(it) >= SURE }.maxByOrNull { it.start } ?: all.maxWith(compareBy({ chance(it) }, { it.start }))
    return all.map { it.copy(recommended = it.id == top.id) }
}

/** A row of a stop's board: something that leaves there or, on the board of arrivals, gets there. */
data class Departure(
    val tripId: String,
    val stationId: String?,
    /** Of the board of arrivals: the times are those, and `origin` is where it comes from. */
    val arrival: Boolean = false,
    /** Planned and expected departure or arrival (epoch ms). */
    val scheduled: Long,
    val expected: Long,
    val delayMin: Int? = null,
    val realTime: Boolean,
    val line: String,
    /** What the board can be filtered by: the line, or "ICE" for the ICE 104. */
    val service: String = line,
    val headsign: String,
    val origin: String = "",
    val vehicle: VehicleKind,
    val color: String,
    val textColor: String,
    val track: String? = null,
    val trackChanged: Boolean = false,
    val cancelled: Boolean = false,
    /** Name of the stop/platform group it leaves from (stations have several). */
    val stopName: String,
    val notices: List<TransitNotice> = emptyList(),
)

// ---- Parsing (pure) ----------------------------------------------------------------------

private val STREET_MODES = mapOf(
    "WALK" to LegKind.WALK,
    "BIKE" to LegKind.BIKE,
    "RENTAL" to LegKind.RENTAL,
    "CAR" to LegKind.CAR,
    "CAR_PARKING" to LegKind.CAR,
    "CAR_DROPOFF" to LegKind.CAR,
)

fun vehicleKind(mode: String): VehicleKind = when (mode) {
    "SUBWAY", "METRO" -> VehicleKind.SUBWAY
    "TRAM" -> VehicleKind.TRAM
    "BUS", "COACH", "ODM", "RIDE_SHARING", "FLEX" -> VehicleKind.BUS
    "FERRY" -> VehicleKind.FERRY
    "AIRPLANE" -> VehicleKind.PLANE
    "FUNICULAR", "AERIAL_LIFT", "AREAL_LIFT", "CABLE_CAR" -> VehicleKind.CABLE
    else -> VehicleKind.TRAIN
}

/** Colours for lines without a GTFS route_color (one per vehicle class). */
val DEFAULT_LINE_COLORS = mapOf(
    VehicleKind.TRAIN to "#475569",
    VehicleKind.SUBWAY to "#1d4ed8",
    VehicleKind.TRAM to "#be123c",
    VehicleKind.BUS to "#7c3aed",
    VehicleKind.FERRY to "#0e7490",
    VehicleKind.PLANE to "#334155",
    VehicleKind.CABLE to "#a16207",
)

private val HEX_COLOR = Regex("^[0-9a-f]{6}$", RegexOption.IGNORE_CASE)

/** GTFS colours come as "RRGGBB" (sometimes with "#"); anything else is ignored. */
fun cssColor(gtfs: String?): String? {
    val hex = gtfs?.removePrefix("#") ?: return null
    return if (HEX_COLOR.matches(hex)) "#${hex.lowercase(Locale.ROOT)}" else null
}

private fun luminance(hex: String): Double {
    val n = hex.substring(1).toInt(16)
    fun lin(c: Int): Double {
        val v = c / 255.0
        return if (v <= 0.03928) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
    }
    return 0.2126 * lin((n shr 16) and 255) + 0.7152 * lin((n shr 8) and 255) + 0.0722 * lin(n and 255)
}

/** WCAG contrast ratio of two "#rrggbb" colours (1–21). */
fun contrastRatio(a: String, b: String): Double {
    val (lo, hi) = listOf(luminance(a), luminance(b)).sorted()
    return (hi + 0.05) / (lo + 0.05)
}

/** Black or white, whichever reads better on `bg`. */
fun contrastText(bg: String): String =
    if (contrastRatio(bg, "#000000") >= contrastRatio(bg, "#ffffff")) "#000000" else "#ffffff"

/**
 * The feed's text colour if it can be read on the line colour (small badge text: WCAG's
 * 4.5:1), else black or white. White on an orange "RE 5" badge measured 2.96:1.
 */
fun lineTextColor(bg: String, feed: String?): String =
    if (feed != null && contrastRatio(bg, feed) >= 4.5) feed else contrastText(bg)

private val TRAIN_CLASS = mapOf("HIGHSPEED_RAIL" to "ICE", "LONG_DISTANCE" to "IC")
private val DIGITS = Regex("^\\d+$")
private val SHORT_CODE = Regex("^([A-Z]{1,3})(\\d{1,4})$")

/**
 * Line label as people know it: "RE 1", "S 6", "ICE 104", "Intercity", "132".
 * - DELFI gives DB long-distance trains only their line number ("43"); passengers know the
 *   train number ("ICE 104", from trip_short_name "000104") from the departure boards.
 * - Short codes are spaced like on the trains: "RB48" → "RB 48", "S12" → "S 12".
 */
fun lineLabel(displayName: String?, routeShortName: String?, tripShortName: String?, mode: String): String {
    // some feeds name unknown lines "?" (trains of mode OTHER at Amsterdam Centraal): no name,
    // the chip shows the vehicle alone
    fun name(v: String?) = v?.takeUnless { it.trim() == "?" }?.takeIf { it.isNotEmpty() }
    val raw = (name(displayName) ?: name(routeShortName) ?: name(tripShortName) ?: "").trim()
    val cls = TRAIN_CLASS[mode]
    if (cls != null && DIGITS.matches(raw)) {
        val train = tripShortName?.trimStart('0')
        return "$cls ${if (!train.isNullOrEmpty() && DIGITS.matches(train)) train else raw}"
    }
    val code = SHORT_CODE.matchEntire(raw) ?: return raw
    return "${code.groupValues[1]} ${code.groupValues[2]}"
}

private val GLEIS = Regex("\\bGleis\\s+(\\d+[a-z]?(?:\\s*[+/]\\s*\\d+[a-z]?)*)", RegexOption.IGNORE_CASE)
private val GLEIS_SPLIT = Regex("\\s*[+/]\\s*")

/**
 * A platform word some publishers write into the code ("Gl. 3", "Gl3", "Bstg. B", "Pos. 4",
 * "Plattform 3"): the label adds one in the user's language. Only before a number or a single
 * letter, so that "Gleis", "Gl-ZB" and "Post" stay as they are.
 */
private val PLATFORM_WORD = Regex(
    "^(?:gleis|gl|bussteig|bstg|steig|stg|platt?form|pl|pos|quai)(?:\\.?\\s*(?=\\d)|[.\\s]\\s*(?=[a-z]$))",
    RegexOption.IGNORE_CASE,
)

/**
 * Platform to show. DELFI's platform_code is sometimes an internal number ("85") while the
 * stop's description has the real one ("Bahnsteig Gleis 1"); "Gleis 17+18" with track 18
 * keeps the more precise "18".
 */
fun platformOf(track: String?, scheduledTrack: String?, description: String?): String? {
    val known = (track?.takeIf { it.isNotEmpty() } ?: scheduledTrack)
        ?.trim()?.replace(PLATFORM_WORD, "")?.takeIf { it.isNotEmpty() }
    // moved to another platform: that one, whatever the stop's description says of the planned one
    if (!track.isNullOrEmpty() && !scheduledTrack.isNullOrEmpty() && track != scheduledTrack) return known
    val named = GLEIS.find(description.orEmpty())?.groupValues?.get(1)?.split(GLEIS_SPLIT)
    if (named != null && (known == null || known !in named)) return named.joinToString("/")
    return known
}

/** Headsigns that don't say where the vehicle goes (DELFI: "Hauptbahnhof"). */
private val VAGUE_HEADSIGN = Regex("^(hauptbahnhof|hbf|bahnhof|bf|centraal|centrum|zentrum|zob)$", RegexOption.IGNORE_CASE)

/** The headsign, or the trip's last stop when the headsign alone is ambiguous. */
fun headsignOf(headsign: String?, tripTo: String?): String {
    val h = headsign.orEmpty().trim()
    if (!tripTo.isNullOrEmpty() && (h.isEmpty() || VAGUE_HEADSIGN.matches(h))) return tripTo
    return h
}

/** An ISO time as epoch ms; null for what is none. */
internal fun parseTime(iso: String?): Long? {
    if (iso.isNullOrEmpty()) return null
    return runCatching { Instant.parse(iso).toEpochMilli() }
        .recoverCatching { OffsetDateTime.parse(iso).toInstant().toEpochMilli() }
        .getOrNull()
}

private fun delayMin(actual: String?, scheduled: String?): Int? {
    val a = parseTime(actual) ?: return null
    val s = parseTime(scheduled) ?: return null
    return ((a - s) / 60_000.0).roundToInt()
}

private fun stopOf(p: MotisPlace) = TransitStop(
    name = p.name,
    lngLat = LngLat(p.lon, p.lat),
    stopId = p.stopId?.takeIf { it.isNotEmpty() },
    parentId = p.parentId?.takeIf { it.isNotBlank() },
    track = platformOf(p.track, p.scheduledTrack, p.description),
    trackChanged = !p.track.isNullOrEmpty() && !p.scheduledTrack.isNullOrEmpty() && p.track != p.scheduledTrack,
    cancelled = p.cancelled == true,
    time = parseTime(p.departure ?: p.arrival),
    notices = noticesOf(p.notices),
)

private fun noticesOf(notices: List<MotisNotice>?): List<TransitNotice> =
    notices.orEmpty().map { TransitNotice(it.title, it.text, parseTime(it.from), parseTime(it.until), it.general) }

/** The headlines alone: all a transit service from before `notices` has that can be shown as it is. */
private fun headlines(alerts: List<MotisAlert>?): List<TransitNotice> =
    alerts.orEmpty().mapNotNull { a -> (a.headerText?.takeIf { it.isNotEmpty() } ?: a.descriptionText).orEmpty().trim().takeIf { it.isNotEmpty() } }
        .distinct().map { TransitNotice(it) }

private fun isLive(why: String?) = why?.let { it != "NO_RT_DATA" }

// Same clues as the planner (longwalks.ts). A bus name alone is only a reason to check.
private val ON_CALL_NAME = Regex("ruf-?(?:bus|taxi)|anruf|taxi-?bus|bedarfsverkehr", RegexOption.IGNORE_CASE)
private val ON_CALL_CODE = Regex("""(?<!\p{L})A[SL]T(?!\p{L})""")

private fun MotisLeg.possibleOnCall(): Boolean {
    if (mode != "BUS") return false
    val names = "$headsign|$displayName|$routeLongName"
    return ON_CALL_NAME.containsMatchIn(names) || ON_CALL_CODE.containsMatchIn(names)
}

internal fun parseLeg(leg: MotisLeg): TransitLeg {
    val street = STREET_MODES[leg.mode]
    val shape = if (leg.legGeometry.points.isNotEmpty()) decodePolyline(leg.legGeometry.points, leg.legGeometry.precision)
    else listOf(LngLat(leg.from.lon, leg.from.lat), LngLat(leg.to.lon, leg.to.lat))
    var out = TransitLeg(
        kind = street ?: LegKind.TRANSIT,
        from = stopOf(leg.from),
        to = stopOf(leg.to),
        start = parseTime(leg.startTime) ?: 0,
        end = parseTime(leg.endTime) ?: 0,
        realTime = leg.realTime,
        durationS = leg.duration,
        shape = shape,
        distanceM = leg.distance,
        stayOn = leg.interlineWithPreviousLeg == true,
        intermediateStops = leg.intermediateStops.orEmpty().map(::stopOf),
        cancelled = leg.cancelled == true,
        notices = if (leg.notices != null) noticesOf(leg.notices) else headlines(leg.alerts),
        steps = leg.steps == true,
        stepsUnchecked = leg.steps != true && leg.stepsUnchecked == true,
        nearbyExit = leg.nearbyExit?.trim()?.takeIf { street == LegKind.WALK && it.isNotEmpty() },
    )
    if (leg.mode == "RENTAL") {
        val r = leg.rental
        out = out.copy(
            rentalSystem = r?.systemName.orEmpty(),
            rentalStation = r?.fromStationName?.takeIf { it.isNotEmpty() },
            rentalFormFactor = r?.formFactor,
            rentalElectric = r?.propulsionType == "ELECTRIC_ASSIST" || r?.propulsionType == "ELECTRIC",
            rentalUrl = listOfNotNull(r?.rentalUriWeb, r?.url).firstOrNull { it.startsWith("https://") },
            rentalCredit = (r?.credit as? JsonObject)?.credit(),
        )
    }
    if (street == null) {
        val vehicle = vehicleKind(leg.mode)
        val color = cssColor(leg.routeColor) ?: DEFAULT_LINE_COLORS.getValue(vehicle)
        out = out.copy(
            vehicle = vehicle,
            mode = leg.mode,
            possibleOnCall = leg.possibleOnCall(),
            run = leg.tripId?.takeIf { it.isNotEmpty() }?.let { Run(it, parseTime(leg.scheduledStartTime) ?: 0, parseTime(leg.scheduledEndTime) ?: 0) },
            line = lineLabel(leg.displayName, leg.routeShortName, leg.tripShortName, leg.mode).takeIf { it.isNotEmpty() },
            headsign = headsignOf(leg.headsign, leg.tripTo?.name).takeIf { it.isNotEmpty() },
            agency = leg.agencyName?.takeIf { it.isNotEmpty() },
            color = color,
            textColor = lineTextColor(color, cssColor(leg.routeTextColor)),
            // (without live data only one that was known before is late: /v6/follow)
            departureDelayMin = delayMin(leg.startTime, leg.scheduledStartTime)?.takeIf { leg.realTime || it != 0 },
            arrivalDelayMin = delayMin(leg.endTime, leg.scheduledEndTime)?.takeIf { leg.realTime || it != 0 },
            departureLive = isLive(leg.from.departureTimestampReason),
            arrivalLive = isLive(leg.to.arrivalTimestampReason),
            secondClassDepartureForecast = if (out.cancelled || out.from.cancelled) null else when (leg.secondClassDepartureForecast) {
                "manySeatsAvailable" -> SeatForecast.MANY_SEATS
                "fewSeatsAvailable" -> SeatForecast.FEW_SEATS
                "standingRoomOnly" -> SeatForecast.STANDING_ONLY
                else -> null
            },
            ifMissed = leg.ifMissed?.let {
                val stranded = when (it.stranded) {
                    "midnight" -> Stranded.MIDNIGHT
                    "night" -> Stranded.NIGHT
                    else -> null
                }
                IfMissed(it.risky, it.itinerary?.let(::parseItinerary), stranded)
            },
            ride = leg.tripId?.let { trip ->
                val (on, off) = (leg.from.stopId ?: return@let null) to (leg.to.stopId ?: return@let null)
                RideIds(trip, on, leg.scheduledStartTime.ifEmpty { leg.startTime }, off, leg.scheduledEndTime.ifEmpty { leg.endTime }, leg.from.parentId?.ifBlank { null }, leg.to.parentId?.ifBlank { null })
            },
        )
    }
    return out
}

/**
 * A walk from a stop to that same stop: the same id, or with no way walked (no distance and no
 * line, or a distance under a metre: the transit service's walk to a stop as the destination) between two ends a few metres apart or of one name (MOTIS' change of platform at one
 * station, "Köln Messe/Deutz Bf" to "Köln Messe/Deutz Bf"). Two stops with a way walked between
 * them are two stops, however close and whatever they are called.
 */
private fun sameStop(a: TransitStop, b: TransitStop, walk: MotisLeg): Boolean =
    (a.stopId != null && a.stopId == b.stopId) ||
        (noWay(walk) && (distanceM(a.lngLat, b.lngLat) < 10 || (a.name.isNotBlank() && a.name == b.name)))

private fun noWay(walk: MotisLeg): Boolean = walk.distance?.let { it < 1 } ?: walk.legGeometry.points.isEmpty()

internal fun parseItinerary(it: MotisItinerary): TransitItinerary {
    // MOTIS adds 0-minute walks between two legs at the same stop; they only add noise. Not
    // one that has steps or couldn't be checked (a step-free plan): short as it is, it is the
    // stairs out of the station
    val all = it.legs.map(::parseLeg)
    // (a placeholder walks from a stop to that same stop; a real 45 s walk across the road
    // to another stop, or from the last stop to the door, stays)
    val legs = all.filterIndexed { i, l ->
        !(l.kind == LegKind.WALK && l.durationS < 60 && all.size > 1 && i > 0 && sameStop(l.from, l.to, it.legs[i])) || l.steps || l.stepsUnchecked
    }
    return TransitItinerary(
        // Direct rentals from different providers can have the same departure and modes.
        id = (listOf(it.startTime) + it.legs.map { l -> l.tripId ?: l.rental?.providerId ?: l.mode }).joinToString("|"),
        start = parseTime(it.startTime) ?: 0,
        end = parseTime(it.endTime) ?: 0,
        durationS = it.duration,
        transfers = it.transfers,
        legs = legs,
        realTime = legs.any { l -> l.realTime },
        cancelled = legs.any { l -> l.cancelled },
        recommended = it.recommended,
    )
}

private fun parseNoTimetable(it: MotisNoTimetable?): NoTimetable? =
    it?.let { runCatching { NoTimetable(LocalDate.parse(it.from), it.partly) }.getOrNull() }

internal fun parsePlan(res: MotisPlanResponse): TransitPlan {
    // only itineraries that use transit; walking the whole way is `walk`
    val trips = res.itineraries.map(::parseItinerary)
    val asked = res.chancesId?.let { ChancesToAsk(it, trips.map { trip -> trip.id }) }
    var itineraries = trips.filter { it.legs.any { l -> l.kind == LegKind.TRANSIT } }.map { it.copy(chancesAsked = asked?.id) }
    val walk = res.direct.firstOrNull { d -> d.legs.all { it.mode == "WALK" } }?.let(::parseItinerary)
    // a shared bike or scooter the whole way is a real option next to the connections
    val ride = res.direct.filter { d -> d.legs.any { it.mode == "RENTAL" } }.minByOrNull { it.duration }
    if (ride != null) {
        itineraries = (itineraries + parseItinerary(ride)).sortedWith(compareBy({ it.end }, { it.start }))
    }
    return TransitPlan(
        itineraries, walk, res.previousPageCursor?.takeIf { it.isNotEmpty() }, res.nextPageCursor?.takeIf { it.isNotEmpty() },
        asked, parseNoTimetable(res.noTimetable),
    )
}

// Match across real-time platform changes, but never by a potentially shared name.
private fun MotisPlace.stationId() = parentId?.takeIf { it.isNotBlank() } ?: stopId

private val NUMBERED = Regex("""(.*\S) (\d+)""")

/** "ICE" of the ICE 104 and "TGV" of the TGV 6607: numbers of trains, not of lines. */
private fun serviceOf(line: String, tripShortName: String?): String {
    val (name, number) = NUMBERED.matchEntire(line)?.destructured ?: return line
    return if (number == tripShortName?.trimStart('0')) name else line
}

internal fun parseDepartures(res: MotisStopTimesResponse, arrival: Boolean = false): List<Departure> = res.stopTimes.map { st ->
    val p = st.place
    val planned = if (arrival) p.scheduledArrival else p.scheduledDeparture
    val current = if (arrival) p.arrival else p.departure
    val line = lineLabel(st.displayName, st.routeShortName, st.tripShortName, st.mode)
    val vehicle = vehicleKind(st.mode)
    val color = cssColor(st.routeColor) ?: DEFAULT_LINE_COLORS.getValue(vehicle)
    Departure(
        tripId = st.tripId,
        stationId = p.stationId(),
        arrival = arrival,
        scheduled = parseTime(planned ?: current) ?: 0,
        expected = parseTime(current ?: planned) ?: 0,
        delayMin = if (st.realTime) delayMin(current, planned) else null,
        realTime = st.realTime,
        line = line,
        service = serviceOf(line, st.tripShortName),
        headsign = headsignOf(st.headsign, st.tripTo?.name),
        origin = st.tripFrom?.name.orEmpty(),
        vehicle = vehicle,
        color = color,
        textColor = lineTextColor(color, cssColor(st.routeTextColor)),
        track = platformOf(p.track, p.scheduledTrack, p.description),
        trackChanged = !p.track.isNullOrEmpty() && !p.scheduledTrack.isNullOrEmpty() && p.track != p.scheduledTrack,
        cancelled = st.cancelled || st.tripCancelled,
        stopName = p.name,
        notices = noticesOf(st.notices),
    )
}

data class CallTime(val scheduled: Long?, val updated: Long?, val observed: Boolean)

data class TripCall(val stop: TransitStop, val arrival: CallTime, val departure: CallTime)

data class TripStops(val calls: List<TripCall>, val boarding: Int)

// Each event has its own source. Even on a live trip some times are just the timetable.
private fun callTime(schedule: String?, time: String?, reason: String?): CallTime {
    val scheduled = parseTime(schedule)
    val updated = when (reason) {
        "OBSERVED", "PREDICTED", "PROPAGATED" -> parseTime(time)
        "INCONSISTENT_RT" -> parseTime(time)?.takeUnless { it == scheduled }
        else -> null
    }
    return CallTime(scheduled, updated, reason == "OBSERVED")
}

internal fun tripStops(trip: MotisItinerary, departure: Departure): TripStops? {
    // MOTIS joins stay-seated legs into one run under the *first* trip id, even when
    // asked for a later one. Match the precise call, including on loops and delayed trips.
    val leg = trip.legs.singleOrNull() ?: return null
    val places = listOf(leg.from) + leg.intermediateStops.orEmpty() + leg.to
    val boarding = places.indices.singleOrNull { i ->
        val p = places[i]
        p.stationId() == departure.stationId && parseTime(if (departure.arrival) p.scheduledArrival else p.scheduledDeparture) == departure.scheduled
    } ?: return null
    val calls = places.map { p ->
        TripCall(
            stopOf(p).copy(cancelled = leg.cancelled == true || p.cancelled == true),
            callTime(p.scheduledArrival, p.arrival, p.arrivalTimestampReason),
            callTime(p.scheduledDeparture, p.departure, p.departureTimestampReason),
        )
    }
    return TripStops(calls, boarding)
}

/** [licence] is empty when it isn't known. */
data class Credit(val name: String, val licence: String)

/**
 * Whose data public transport answers are made of (web: @openwebmap/shared/transit-attribution).
 * The transit service sends it with every plan and departure board, so the app names the
 * publishers of countries added after it was built.
 */
data class TransitCredits(
    val timetables: List<Credit>,
    /** Their delays and alerts (GTFS-RT), whose licence can be another one (DELFI's alerts: CC BY-SA). */
    val realtime: List<Credit>,
    /** Shared bikes and scooters (GBFS), named when a connection uses one. */
    val sharing: List<Credit>,
    /** A page of the server that names all publishers, when they are too many for a line. */
    val page: String? = null,
)

/** For a server that doesn't send its credits yet (web: `TRANSIT_CREDITS`). */
val TRANSIT_CREDITS = TransitCredits(
    timetables = TIMETABLE_PUBLISHERS.map { (name, licence) -> Credit(name, licence) },
    realtime = REALTIME_PUBLISHERS.map { (name, licence) -> Credit(name, licence) },
    sharing = listOf(
        Credit("MobiData BW", "DL-DE-BY-2.0"),
        Credit("nextbike", "CC0"),
        Credit("JCDecaux", "Licence Ouverte"),
        Credit("Donkey Republic", "CC0"),
        Credit("esel.ac", "CC BY 4.0"),
    ),
    page = "/api/transit/v1/credits",
)

/** The router, named after the timetables. */
val ROUTER_CREDIT = Credit("MOTIS", "MIT")

/** "DELFI e.V. (CC BY 4.0) · OpenOV (CC0) · …" */
fun List<Credit>.line(): String = joinToString(" · ") { if (it.licence.isEmpty()) it.name else "${it.name} (${it.licence})" }

private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun JsonObject.credit(): Credit? = text("name")?.takeIf { it.isNotBlank() }?.let { Credit(it, text("licence").orEmpty()) }

private fun JsonObject.credits(key: String): List<Credit> = (this[key] as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.credit() }

/**
 * Whose shared vehicles these connections use, each publisher once: as their legs say, else as the
 * last answer did (web: `sharingCredits`). Empty without a shared vehicle.
 */
fun TransitCredits.sharingOf(itineraries: List<TransitItinerary>): List<Credit> {
    val credits = itineraries.flatMap { it.legs }.filter { it.kind == LegKind.RENTAL }.map { it.rentalCredit }
    return if (credits.any { it == null }) sharing else credits.filterNotNull().distinct()
}

/** An answer's credits, or the app's own when it names no timetable's publisher (web: `parseTransitCredits`). */
internal fun creditsOf(sent: JsonElement?): TransitCredits {
    val credits = sent as? JsonObject ?: return TRANSIT_CREDITS
    // a path on the server, not an address elsewhere
    val page = credits.text("page")?.takeIf { Regex("/[\\w.-][\\w/.-]*").matches(it) }
    val timetables = credits.credits("timetables")
    if (timetables.isEmpty() && page == null) return TRANSIT_CREDITS
    // (a server from before this list relays the same feeds)
    val realtime = if ("realtime" in credits) credits.credits("realtime") else TRANSIT_CREDITS.realtime
    return TransitCredits(timetables, realtime, credits.credits("sharing").ifEmpty { TRANSIT_CREDITS.sharing }, page)
}

/** What kind of shared vehicle a rental leg rides (web: TransitPanel's RentalLegView). */
enum class RentalKind { BIKE, SCOOTER, CAR }

fun rentalKind(formFactor: String?): RentalKind = when {
    formFactor == "CAR" -> RentalKind.CAR
    formFactor?.startsWith("SCOOTER") == true || formFactor == "MOPED" -> RentalKind.SCOOTER
    else -> RentalKind.BIKE
}

// ---- Requests ----------------------------------------------------------------------------

/**
 * No connection could be planned (`noRoute`: none exists, as far as the data goes; `busy`: too many
 * trips are being planned, it works again in a moment).
 */
class TransitException(message: String, val noRoute: Boolean = false, cause: Throwable? = null, val busy: Boolean = false) :
    Exception(message, cause)

/** Restrictions shared by trip searches and travel-time areas. */
@Serializable
data class TransitFilters(
    val excludedModes: Set<VehicleKind> = emptySet(),
) {
    /** null leaves all modes available. An empty list must never be sent as "all". */
    internal fun allowedModes(regionalOnly: Boolean): String? {
        if (excludedModes.isEmpty()) return if (regionalOnly) REGIONAL_MODES.joinToString(",") else null
        val modes = if (regionalOnly) REGIONAL_MODES else MODES_OF.values.flatMap { it.split(",") }
        return modes.filterNot { vehicleKind(it) in excludedModes }.joinToString(",")
    }
}

data class TransitQuery(
    val from: LngLat,
    val to: LngLat,
    /** Epoch ms; null = now. */
    val time: Long? = null,
    val arriveBy: Boolean = false,
    /** Paging cursor from a previous plan (earlier/later connections). */
    val cursor: String? = null,
    /** Walks of up to 45 min to and from the stops (see `plan`). */
    val longWalk: Boolean = false,
    /** Step-free walks to the first and from the last stop (MOTIS' wheelchair profile). */
    val wheelchair: Boolean = false,
    /** Local and regional transport only ([REGIONAL_MODES]). */
    val regionalOnly: Boolean = false,
    /** Shared bikes and scooters (GBFS) before, after or instead of transit. */
    val sharing: Boolean = false,
    /** One connection in the next half hour: the time on the transit tab (web: motis.ts `quick`). */
    val quick: Boolean = false,
    /** Own bike along: only trips that carry bikes (MOTIS' `requireBikeTransport`). */
    val bike: Boolean = false,
    /** Drive to a park-and-ride car park first (the transit service's CAR at the start). */
    val parkRide: Boolean = false,
    /** What each missed change costs, and which connection to suggest (more work for the server). */
    val missedChanges: Boolean = false,
    /** How sure the arrivals are will be asked for ([TransitApi.chances]). */
    val chances: Boolean = false,
    val filters: TransitFilters = TransitFilters(),
)

/**
 * Everything but high-speed and long-distance trains (ICE, IC/EC, FlixTrain), night trains,
 * long-distance coaches (FlixBus) and planes: what tickets such as the Deutschlandticket
 * cover. MOTIS takes the modes to use; the class of a line is its GTFS route_type: DELFI
 * sets it for Germany, and for the Dutch and Luxembourg feeds (every train plain rail there)
 * import-transit.sh re-types the international trains (`classify_routes`). Per feed, and
 * the lines that are classed wrongly: docs/data-sources/transit.md, "Local and regional
 * transport only". Port of apps/web/src/transit/motis.ts.
 */
internal val REGIONAL_MODES = listOf(
    // In a MOTIS request METRO also allows SUBURBAN, even when trains are excluded.
    "TRAM", "SUBWAY", "FERRY", "BUS", "REGIONAL_FAST_RAIL", "REGIONAL_RAIL", "SUBURBAN",
    "FUNICULAR", "AERIAL_LIFT", "CABLE_CAR", "OTHER",
)

/** The quickest of the plan's connections, in seconds (web: DirectionsPanel.tsx `shortest`). */
fun quickestS(plan: TransitPlan): Double? = plan.itineraries.minOfOrNull { it.durationS }

/** Keep the planner's order for paging and for switching the preference off again. */
data class TransitSearch(
    val plan: TransitPlan,
    val time: Long,
    val arriveBy: Boolean,
    val fewerTransfers: Boolean,
    val preferredModes: Set<VehicleKind> = emptySet(),
    /** When it was searched for, epoch ms. */
    val foundAt: Long = time,
    /** How the connections that were opened go now, by id. [plan] stays as it was found. */
    val live: Map<String, LiveTrip> = emptyMap(),
    /** The second answer to a search with shared vehicles. Null for a single list. */
    val sharing: SharedTrips? = null,
    val page: TransitPage? = null,
) {
    fun live(trip: TransitItinerary): LiveTrip = live[trip.id] ?: LiveTrip(trip, foundAt)

    /** [asked] for either list: each plan has an answer of its own. */
    fun withChances(asked: ChancesToAsk, trips: Map<String, TripChances>) = copy(
        plan = plan.withChances(asked, trips),
        sharing = sharing?.copy(plan = sharing.plan.withChances(asked, trips, second = true)),
    )

    // MOTIS uses whole minutes. "Leave now" at 14:54:30 includes a trip starting at 14:54.
    private fun minute(ms: Long) = ms / 60_000
    private fun withinTime(trip: TransitItinerary) =
        if (arriveBy) minute(trip.end) <= minute(time) else minute(trip.start) >= minute(time)

    // Earlier/later pages can include trips outside the requested time. A rental for the
    // whole way also has zero transfers, but isn't a direct public transport connection.
    private fun ordered(plan: TransitPlan) = if (!fewerTransfers) plan else plan.copy(
        itineraries = plan.itineraries.sortedWith(compareBy(
            { it.cancelled },
            { !withinTime(it) },
            { it.legs.none { leg -> leg.kind == LegKind.TRANSIT } },
            { it.transfers },
        )),
    )

    private fun usesPreferredMode(trip: TransitItinerary) = !trip.cancelled && withinTime(trip) &&
        trip.legs.any { it.vehicle in preferredModes }

    // Trips using a preferred mode come first, in the order above. A transitModes filter in
    // the request would lose mixed trips and alternatives.
    private fun arranged(plan: TransitPlan) = ordered(plan).let {
        if (preferredModes.isEmpty()) it
        else it.copy(itineraries = it.itineraries.partition(::usesPreferredMode).let { (preferred, others) -> preferred + others })
    }

    val results = arranged(plan)

    /** The second list, in the same order. */
    val sharedResults = sharing?.plan?.let(::arranged)

    /**
     * The one the service suggests, unless the user prefers something else: fewer transfers, or
     * means of transport it doesn't use (web: state.tsx `selectTransitDefault`).
     */
    val suggested = plan.itineraries.firstOrNull { it.recommended && !it.cancelled }?.takeIf { trip ->
        !fewerTransfers && (usesPreferredMode(trip) || plan.itineraries.none(::usesPreferredMode))
    } ?: if (!arriveBy && results.itineraries.firstOrNull()?.let(::withinTime) == false) {
        // Keep earlier alternatives at the top of the timetable, but off the map until chosen.
        results.itineraries.firstOrNull { !it.cancelled && withinTime(it) }
    } else null

    /** Only alternatives were found. */
    val preferredModesMissing = preferredModes.isNotEmpty() && plan.itineraries.isNotEmpty() && plan.itineraries.none(::usesPreferredMode)
}

/** Marks our cursors of a plan with long walks: its pages need the same limits. */
private const val LONG_WALK = "long:"

private fun long(cursor: String?) = cursor?.let { LONG_WALK + it }

private fun latLon(p: LngLat) = String.format(Locale.ROOT, "%.6f,%.6f", p.lat, p.lon)

@Serializable
internal data class CarParkResponse(val id: String, val name: String = "", val lat: Double, val lon: Double, val hiking: Boolean = false)

internal fun planQuery(query: TransitQuery, language: String): List<Pair<String, String>> {
    // shared bikes and scooters are no option in a wheelchair
    // (nor with a bike of one's own)
    val q = query.copy(sharing = query.asksForSharing)
    val long = q.longWalk || q.cursor?.startsWith(LONG_WALK) == true
    val walk = if (long) "2700" else "900"
    return buildList {
        add("fromPlace" to latLon(q.from))
        add("toPlace" to latLon(q.to))
        add("arriveBy" to q.arriveBy.toString())
        // walk up to 15 min to the first and from the last stop (45 min when that finds nothing)
        add("maxPreTransitTime" to walk)
        add("maxPostTransitTime" to walk)
        add("directModes" to if (q.sharing) "WALK,RENTAL" else "WALK")
        // with rental vehicles MOTIS searches every bike/scooter route up to this long, which is
        // slow (7 s for 60 min, 3 s for 30 min in Berlin, 2–3× that under load)
        add("maxDirectTime" to if (q.sharing) "1200" else "3600")
        // stop names, track numbers … in the UI language where feeds have translations
        add("language" to language)
        add("numItineraries" to if (q.quick) "1" else "5")
        add("searchWindow" to if (q.quick) "1800" else "3600")
        add("detailedTransfers" to "false")
        add("joinInterlinedLegs" to "false")
        q.time?.let { add("time" to Instant.ofEpochMilli(it).toString()) }
        q.cursor?.let { add("pageCursor" to it.removePrefix(LONG_WALK)) }
        // park and ride: the car stays at the car park, so only at the start (not in a wheelchair:
        // the walk from the car park isn't checked for steps)
        val drive = q.parkRide && !q.wheelchair
        if (q.sharing || drive) add("preTransitModes" to listOfNotNull("WALK", "RENTAL".takeIf { q.sharing }, "CAR".takeIf { drive }).joinToString(","))
        if (q.sharing) add("postTransitModes" to "WALK,RENTAL")
        // we name the publisher on each rental leg (without this only those old apps name come)
        if (q.sharing) add("credits" to "1")
        if (q.wheelchair) add("pedestrianProfile" to "WHEELCHAIR")
        q.filters.allowedModes(q.regionalOnly)?.let { add("transitModes" to it) }
        if (q.bike) add("requireBikeTransport" to "true")
        if (q.missedChanges) add("missedChanges" to "true")
        if (q.chances) add("chances" to "true")
    }
}

class TransitApi(private val http: Http, private val language: () -> String) {
    private val _credits = MutableStateFlow(TRANSIT_CREDITS)

    /**
     * Whose timetables and shared vehicles the last answer was made of. A plan that stays on the
     * screen while another server is chosen in the settings is credited to that one's publishers
     * after its first answer: accepted, every connection would have to carry its own.
     */
    val credits: StateFlow<TransitCredits> = _credits.asStateFlow()

    private fun keep(sent: JsonElement?) {
        _credits.value = creditsOf(sent)
    }

    private suspend inline fun <reified T> get(path: String, query: List<Pair<String, String>>): T {
        return read { http.get(path, query) }
    }

    private suspend inline fun <reified T> read(ask: () -> HttpResponse): T {
        val res = try {
            // (429: the service's "too many plans, try later")
            ask().also { it.checkShare() }
        } catch (e: ApiException) {
            throw TransitException(e.message ?: "transit failed", cause = e)
        }
        // MOTIS answers 4xx when a place can't be matched to the network / is outside the data;
        // 503 is the service's "busy": too many plans, of everyone's
        if (!res.ok) throw TransitException("transit ${res.status}", noRoute = res.status in 400..499, busy = res.status == 503)
        return decode(res.body)
    }

    private inline fun <reified T> decode(answer: String): T =
        runCatching { lenientJson.decodeFromString<T>(answer) }.getOrElse { throw TransitException("transit: unreadable answer", cause = it) }

    /**
     * Plans a trip. When no connection starts within a 15 min walk (the middle of Tempelhofer
     * Feld, a village far from the next stop), asks again with walks of up to 45 min: a long
     * walk to the train beats "no route".
     */
    suspend fun plan(q: TransitQuery, onEarly: (suspend (TransitPlan) -> Unit)? = null, beforeLongWalk: suspend () -> Unit = {}): TransitPlan {
        val plan = planOnce(q, onEarly)
        // a page of a plan with long walks: the pages after it need the same limits
        fun marked(trips: List<TransitItinerary>) = trips.map { it.copy(longWalk = true) }
        if (q.cursor?.startsWith(LONG_WALK) == true) return plan.copy(itineraries = marked(plan.itineraries), earlierCursor = long(plan.earlierCursor), laterCursor = long(plan.laterCursor))
        if (plan.itineraries.isNotEmpty() || q.cursor != null || q.longWalk) return plan
        // An Outing can hold the expensive retry until it knows the day and destination.
        beforeLongWalk()
        // the second question failing: the walk the first one found is still a way there
        val far = try {
            planOnce(q.copy(longWalk = true))
        } catch (e: TransitException) {
            if (plan.walk != null) return plan else throw e
        }
        if (far.itineraries.isEmpty()) return plan
        return TransitPlan(
            itineraries = marked(far.itineraries),
            walk = far.walk ?: plan.walk,
            earlierCursor = long(far.earlierCursor),
            laterCursor = long(far.laterCursor),
            chances = far.chances,
            noTimetable = far.noTimetable,
        )
    }

    /** How sure the arrivals of a plan's trips are, by trip id: takes longer than the plan. */
    suspend fun chances(asked: ChancesToAsk): Map<String, TripChances> =
        asked.trips.zip(get<MotisChancesResponse>("/api/transit/v6/chances", listOf("id" to asked.id)).trips).associate { (id, trip) ->
            id to TripChances(
                trip.chances?.let { c -> parseTime(c.likely)?.let { Chances(it, parseTime(c.sure), c.inTime, c.guessed) } },
                trip.recommended,
            )
        }

    /** The parameters of a plan, for [follow] on the way. */
    fun paramsOf(q: TransitQuery): String =
        planQuery(q.copy(chances = true, missedChanges = false, cursor = null), language()).joinToString("&") { (name, value) -> "$name=${URLEncoder.encode(value, "UTF-8")}" }

    /**
     * How a trip does that somebody is on, and what else they can do from where they are. None: the
     * trip can't be followed. With the chances in a second answer.
     */
    suspend fun follow(trip: FollowedTrip, now: Long): FollowAnswer? {
        val question = followQuestion(trip) ?: return null
        val res = read<MotisFollowing> { http.postJson("/api/transit/v6/follow", question) }
        res.plan?.credits?.let(::keep)
        return FollowAnswer(res.rides?.map(::parseLeg), res.plan?.let(::parsePlan)?.apart(), res.own, now, aboard = res.at?.aboard == true, said = trip.said, heard = res.known, since = parseTime(res.since))
    }

    /**
     * One request, without [plan]'s second try with long walks (web: motis.ts `planOnce`). [onEarly]
     * gets the first trips before the whole plan is there, where that takes longer.
     */
    suspend fun planOnce(q: TransitQuery, onEarly: (suspend (TransitPlan) -> Unit)? = null): TransitPlan {
        // (the service would still answer with the walk between two stops in the same area)
        if (listOf(q.from, q.to).any { inClosedArea(it, servedRegion.value.countries) }) throw TransitException("a stop is in a closed area", noRoute = true)
        if (q.filters.allowedModes(q.regionalOnly) == "") return TransitPlan(emptyList())
        fun parsed(answer: MotisPlanResponse) = parsePlan(answer.also { keep(it.credits) })
        val query = planQuery(q, language())
        if (onEarly == null || q.asksForSharing) return parsed(get("/api/transit/v6/plan", query))
        var first: TransitPlan? = null
        return try {
            parsed(read {
                http.getLines("/api/transit/v6/plan", query + ("early" to "true")) { line ->
                    parsed(decode(line)).let { first = it; onEarly(it) }
                }
            })
        } catch (e: TransitException) {
            // (the first ones are right, whatever happened to the rest)
            first ?: throw e
        }
    }

    /**
     * Leave now, by shared bike or scooter. Empty access modes skip timetable routing while
     * the service still routes both walks. Keep each operator's offer, including trips longer
     * than the 20 minutes we allow for alternatives to a transit connection.
     */
    suspend fun directRentals(from: LngLat, to: LngLat): TransitPlan {
        val answer = get<MotisPlanResponse>(
            "/api/transit/v6/plan",
            listOf(
                "fromPlace" to latLon(from), "toPlace" to latLon(to),
                "preTransitModes" to "", "postTransitModes" to "",
                "directModes" to "RENTAL", "maxDirectTime" to "3600",
                "credits" to "1",
            ),
        )
        keep(answer.credits)
        val rides = answer.direct.filter { trip ->
            val ride = trip.legs.singleOrNull { it.mode == "RENTAL" }
            ride?.rental?.formFactor in setOf("BICYCLE", "CARGO_BICYCLE", "SCOOTER_STANDING", "SCOOTER_SEATED") &&
                trip.legs.all { it.mode == "WALK" || it.mode == "RENTAL" }
        }
        return TransitPlan(rides.sortedBy { it.duration }.map(::parseItinerary))
    }

    /**
     * Car parks OSM marks for hikers (hiking=yes) within `radiusM`, from the transit service's
     * car parks (scripts/data/build-overlays.sh); search doesn't know the tag. `unnamed`: the
     * name of one without (web: motis.ts `hikersCarParks`).
     */
    suspend fun hikersCarParks(near: LngLat, radiusM: Int, unnamed: String): List<Place> =
        get<List<CarParkResponse>>(
            "/api/transit/v1/carparks",
            listOf("lat" to "%.6f".format(Locale.ROOT, near.lat), "lon" to "%.6f".format(Locale.ROOT, near.lon), "radius" to radiusM.toString()),
        ).filter { it.hiking }.map {
            Place(id = "carpark:${it.id}", name = it.name.ifBlank { unnamed }, lngLat = LngLat(it.lon, it.lat), category = "amenity=parking", tags = mapOf("hiking" to "yes"))
        }

    /**
     * The stops and hikers' car parks within a few hours' hike of a Tour's goal, with the
     * hiking time at SAC level `sac` (web: outing/design.ts `realDeps.starts`).
     */
    suspend fun tourStarts(goal: LngLat, sac: Int): org.openwebmap.app.core.outing.TourStartsDto =
        get(
            "/api/transit/v1/tour-starts",
            listOf(
                "lat" to "%.6f".format(Locale.ROOT, goal.lat), "lon" to "%.6f".format(Locale.ROOT, goal.lon),
                "sac" to sac.toString(), "min" to org.openwebmap.app.core.outing.MIN_HIKE_S.toString(),
            ),
        )

    /** Where one gets to in time, leaving within an hour from `time` (web: transitArea.ts `fetchTransitArea`). */
    suspend fun area(at: LngLat, minutes: Int, time: Long, regionalOnly: Boolean, filters: TransitFilters = TransitFilters()): TransitArea {
        val modes = filters.allowedModes(regionalOnly)
        if (modes == "") return TransitArea(emptyList(), NoTransitArea.NO_MODES)
        return get<TransitAreaDto>("/api/transit/v1/reach", transitAreaQuery(at, minutes, time, modes)).also { keep(it.credits) }.area()
    }

    /**
     * Stages of waymarked hiking routes, for [org.openwebmap.app.core.outing.hikesRequest]'s
     * request (web: outing/hikes.ts `fetchHikes`).
     */
    suspend fun hikes(request: Pair<String, List<Pair<String, String>>>): List<org.openwebmap.app.core.outing.Stage> {
        val res = try {
            http.get(request.first, request.second)
        } catch (e: ApiException) {
            throw org.openwebmap.app.core.outing.HikesException(0, e)
        }
        if (!res.ok) throw org.openwebmap.app.core.outing.HikesException(res.status)
        return runCatching { lenientJson.decodeFromString<org.openwebmap.app.core.outing.StagesDto>(res.body).stages }
            .getOrElse { throw org.openwebmap.app.core.outing.HikesException(0, it) }
    }

    /** What leaves or arrives next at the stop(s) around a point: a station's platforms are grouped. */
    suspend fun board(place: Place, query: BoardQuery): BoardAnswer {
        val station = (query.kind == null || query.kind == VehicleKind.TRAIN) && isTrainStation(place)
        val filtered = station && query.wider && query.kind == VehicleKind.TRAIN
        val near = if (filtered) BoardAnswer(emptyList(), query.n) else boardAt(place.lngLat, query, 150)
        if (!station || (!query.wider && near.rows.any { it.vehicle == VehicleKind.TRAIN })) return near
        val further = try {
            boardAt(place.lngLat, query.copy(kind = VehicleKind.TRAIN), 250).rows
        } catch (e: TransitException) {
            // Keep a first local answer. After a match the card needs the error to keep its trains.
            if (query.wider || (near.rows.isEmpty() && near.noTimetable == null)) throw e
            return near
        }
        return near.withTrains(place, further)
    }

    private suspend fun boardAt(at: LngLat, query: BoardQuery, radius: Int): BoardAnswer {
        val res = get<MotisStopTimesResponse>(
            "/api/transit/v6/stoptimes",
            buildList {
                add("center" to latLon(at))
                add("radius" to radius.toString())
                add("n" to query.n.toString())
                add("language" to language())
                query.time?.let { add("time" to Instant.ofEpochMilli(it).toString()) }
                query.kind?.let { add("mode" to MODES_OF.getValue(it)) }
                if (query.arrivals) {
                    add("arriveBy" to "true")
                    // (else MOTIS lists the arrivals before the time)
                    add("direction" to "LATER")
                }
            },
        )
        keep(res.credits)
        return BoardAnswer(parseDepartures(res, query.arrivals), query.n, noTimetable = parseNoTimetable(res.noTimetable))
    }

    /** The trip as it goes now, one small request for each ride still to come. */
    suspend fun refresh(live: LiveTrip, now: Long): LiveTrip = refreshTrip(live, now) { id ->
        try {
            // (without its line on the map: 1 kB instead of 3)
            get<MotisItinerary>("/api/transit/v6/trip", listOf("tripId" to id, "detailedLegs" to "false", "language" to language()))
        } catch (_: TransitException) {
            null
        }
    }

    suspend fun trip(departure: Departure): TripStops? {
        if (departure.tripId.isBlank() || departure.stationId.isNullOrBlank()) return null
        val trip = get<MotisItinerary>(
            "/api/transit/v6/trip",
            listOf("tripId" to departure.tripId, "language" to language()),
        )
        return tripStops(trip, departure)
    }
}
