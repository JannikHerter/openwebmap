package org.openwebmap.app.core.api

import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.namesOnePlace
import org.openwebmap.app.core.model.sameName
import java.io.Serializable

// What a stop's board asks for and shows of the rows it has (web: transit/board.ts).

/** Rows at first, and how many more each "Show more" brings. */
const val FIRST_ROWS = 12
const val MORE_ROWS = 24

/** What is asked for: more than is shown, to know which kinds and lines there are. */
private const val LOADED_ROWS = 60

/** MOTIS refuses more than 200, and may add the rest of the last minute to what was asked for. */
private const val MAX_ROWS = 150

// The map labels its kinds as amenities. Search can find the station building first.
// public_transport=station can also be a bus station.
private val STATIONS = setOf("railway=station", "building=train_station", "amenity=train_station", "amenity=station")

/** Only a named railway station can look for trains beyond the local stops. */
internal fun isTrainStation(place: Place) = place.category in STATIONS && place.name.isNotBlank()

/** Show more and line filters must reach the platforms that supplied the choices. */
data class BoardAnswer(val rows: List<Departure>, val asked: Int, val wider: Boolean = false, val noTimetable: NoTimetable? = null)

/** Keep the stops around the pin. Further out, even another station can be close. */
internal fun BoardAnswer.withTrains(place: Place, further: BoardAnswer): BoardAnswer {
    // As on the card, "Connolly" and "Dublin Connolly" name one place. Abbreviations
    // and other aliases from search must match in full.
    fun matches(stop: String) = namesOnePlace(place.name, stop) ||
        (place.localName != null && namesOnePlace(place.localName, stop)) ||
        place.otherNames.any { sameName(it, stop) }
    fun atStation(d: Departure) = d.vehicle == VehicleKind.TRAIN && matches(d.stopName)
    val trains = further.rows.filter(::atStation)
    // What one of the two answers doesn't know, the other one's rows don't make up for.
    val others = if (noTimetable != null) trains else rows
    val ended = (noTimetable ?: further.noTimetable)?.let { it.copy(partly = it.partly || others.isNotEmpty()) }
    if (trains.isEmpty()) return copy(noTimetable = ended)
    // Show more can now reach a train on both boards. MOTIS groups its listings
    // together in the wider answer.
    val local = rows.filterNot(::atStation)
    val all = if (local.isEmpty()) trains else (local + trains).sortedBy { it.expected }.take(MAX_ROWS)
    return BoardAnswer(all, asked, wider = true, noTimetable = ended)
}

/** The MOTIS modes [vehicleKind] makes each kind of. */
internal val MODES_OF = mapOf(
    VehicleKind.TRAIN to "HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_RAIL,REGIONAL_FAST_RAIL,SUBURBAN,OTHER",
    VehicleKind.SUBWAY to "SUBWAY",
    VehicleKind.TRAM to "TRAM",
    VehicleKind.BUS to "BUS,COACH,ODM,RIDE_SHARING,FLEX",
    VehicleKind.FERRY to "FERRY",
    VehicleKind.PLANE to "AIRPLANE",
    VehicleKind.CABLE to "FUNICULAR,AERIAL_LIFT,CABLE_CAR",
)

/** `time`: epoch ms, none: from now on. `n`: rows. */
data class BoardQuery(
    val arrivals: Boolean = false,
    val time: Long? = null,
    val kind: VehicleKind? = null,
    val n: Int = LOADED_ROWS,
    /** The mixed board found trains beyond the local stops. */
    val wider: Boolean = false,
)

/** What a board can be filtered by; `service`: [Departure.service]. */
data class BoardLine(val vehicle: VehicleKind, val service: String) : Serializable

private val Departure.boardLine get() = BoardLine(vehicle, service)

private val KINDS = listOf(
    VehicleKind.TRAIN, VehicleKind.SUBWAY, VehicleKind.TRAM, VehicleKind.BUS, VehicleKind.FERRY, VehicleKind.CABLE, VehicleKind.PLANE,
)

private val NUMBER = Regex("""\d+""")

/** "S 2" before "S 11": numbers of one length sort like words. */
private fun sortable(service: String) = NUMBER.replace(service.lowercase()) { it.value.padStart(8, '0') }

/** The lines known so far and those of these rows, by kind and name: S 1, S 2, S 11. */
fun withLines(known: List<BoardLine>, rows: List<Departure>): List<BoardLine> =
    (known + rows.map { it.boardLine }.filter { it.service.isNotEmpty() }).distinct()
        .sortedWith(compareBy({ KINDS.indexOf(it.vehicle) }, { sortable(it.service) }))

fun kindsOf(lines: List<BoardLine>): List<VehicleKind> = KINDS.filter { kind -> lines.any { it.vehicle == kind } }

/** `time`: epoch ms, none: from now on. */
data class BoardFilter(val time: Long? = null, val kind: VehicleKind? = null, val line: BoardLine? = null) : Serializable

/**
 * The rows that pass the filter. On a board from now on only those still to come (with a
 * minute's grace: "now"): one that couldn't be asked for again must not show trains that left.
 */
fun boardRows(rows: List<Departure>, f: BoardFilter, nowMs: Long): List<Departure> = rows.filter {
    (f.time != null || it.expected >= nowMs - 60_000) && (f.kind == null || it.vehicle == f.kind) && (f.line == null || it.boardLine == f.line)
}

/** How many rows to ask for to show `limit`; one line's are few among the others of its kind. */
fun rowsToAsk(limit: Int, f: BoardFilter): Int = if (f.line != null || limit > LOADED_ROWS) MAX_ROWS else LOADED_ROWS

/**
 * The limit after "Show more"; null: there is no more. `asked` is how many rows the answer of
 * `loaded` rows was asked for. The service leaves a train's second listings out of it.
 */
fun nextLimit(limit: Int, shown: Int, loaded: Int, asked: Int): Int? = when {
    shown > limit -> limit + MORE_ROWS
    asked < MAX_ROWS && loaded * 2 >= asked -> LOADED_ROWS + MORE_ROWS
    else -> null
}
