package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.countryAt
import org.openwebmap.app.core.geo.lineLength
import kotlin.math.roundToInt

/*
 * What a connection costs, as far as open data lets us say: a port of the web app's
 * transit/fares.ts (docs/data-sources/transit.md, "Fares"). None of the timetables has fare
 * files, so this is worked out from published rules, never a quote:
 * - Luxembourg: public transport is free in 2nd class; cross-border trips aren't.
 * - Germany: local and regional transport is covered by the Deutschlandticket. The transport
 *   associations' fares aren't open data; for trips inside Berlin (and to Potsdam), Hamburg and
 *   Munich the stops' district tells the ticket: its published price.
 * - Netherlands: an estimate of the full adult fare (NS' table for trains, base fare + per-km
 *   rate for buses, trams and metros).
 * Anything else (long-distance trains, ferries, trips across a border, shared bikes): null.
 */

sealed interface Fare {
    data object Free : Fare
    data object Deutschlandticket : Fare

    /** Euro cents, rounded to 10 cents. */
    data class Estimate(val cents: Int) : Fare
    /** A transport association's single ticket that covers the trip ("Berlin AB"), at its
     * published full fare; the Deutschlandticket covers it too. */
    data class Single(val cents: Int, val ticket: String) : Fare
}

/** Midnight starting `date` (yyyy-mm-dd) in Germany and the Netherlands (fares change in winter). */
private fun cet(date: String): Long = java.time.OffsetDateTime.parse("${date}T00:00:00+01:00").toInstant().toEpochMilli()

/** Lines the Deutschlandticket covers, by their class (not ferries, cable cars, on-demand buses). */
private val DEUTSCHLANDTICKET_MODES = setOf("BUS", "TRAM", "SUBWAY", "METRO", "SUBURBAN", "REGIONAL_RAIL", "REGIONAL_FAST_RAIL")

/** Long-distance trains, coaches and planes: their own fares everywhere. */
private val LONG_DISTANCE_MODES = setOf("HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL", "COACH", "AIRPLANE")

private val IFOPT = Regex("^[a-z0-9-]+_([a-z]{2}):", RegexOption.IGNORE_CASE)

/** ATP's ids start with a country number: 0001, 0002, 0009 Luxembourg (0003 BE, 0004 FR, 0005 DE). */
private val ATP = Regex("^lu_000(\\d)")

/** The Swiss feed's stations abroad: UIC numbers (80 Germany, 84 Netherlands, 88 Belgium, 82 Luxembourg). */
private val UIC = Regex("^ch_(?:Parent)?(8\\d)\\d{5}(?:_|$)")
private val UIC_COUNTRIES = mapOf("80" to "de", "84" to "nl", "88" to "be", "82" to "lu")

/** The Swiss feed's German bus stops: SLOIDs with the DiDok country 11 (and their platforms). */
private val SLOID_DE = Regex("^ch_(?:Parent)?ch:1:sloid:11\\d{5}(?::|_|$)")

/**
 * The country a stop is in: from DELFI's IFOPT ids ("de_de:05315:11201", "de_pl:…"), ATP's ids
 * (the Moselle villages are too close to the border), else where it stands, but a stop of another
 * feed in Germany (Emmerich in the Dutch one) is left unknown: the Deutschlandticket may not be
 * valid on that line.
 */
fun stopCountry(stop: TransitStop): String? {
    if (SLOID_DE.containsMatchIn(stop.stopId.orEmpty())) return "de"
    IFOPT.find(stop.stopId.orEmpty())?.groupValues?.get(1)?.lowercase()?.let { return it.takeIf { c -> c in setOf("de", "nl", "be", "lu") } }
    ATP.find(stop.stopId.orEmpty())?.groupValues?.get(1)?.let { return if (it in setOf("1", "2", "9")) "lu" else null }
    UIC.find(stop.stopId.orEmpty())?.groupValues?.get(1)?.let { return UIC_COUNTRIES[it] }
    val country = countryAt(stop.lngLat)
    return if (country == "de" && stop.stopId != null) null else country
}

/** NS' 2026 table holds until 2027-06-01 (the 2027 rise was put off to June): no estimate after. */
private val NL_FARES_UNTIL = java.time.OffsetDateTime.parse("2027-06-01T00:00:00+02:00").toInstant().toEpochMilli()

/**
 * Buses, trams and metros, each from its date: the national base fare (once per journey when
 * changing within 35 min) and a per-km rate (17.8 to 21.5 ct in 2026, about 20; +4.43 % in 2027).
 */
private class NlRates(val from: String, val baseCents: Int, val kmCents: Int)

private val NL_RATES = listOf(NlRates("2026-01-01", 116, 20), NlRates("2027-01-01", 121, 21))
private const val NL_TRANSFER_MS = 35 * 60_000L

/** NS, 2nd class, full fare in 10-cent steps for 8 (and fewer) to 200 (and more) fare units, 2026. */
private val NS_DIMES = intArrayOf(
    30, 33, 35, 37, 40, 42, 44, 46, 49, 51, 53, 55, 58, 60, 62, 64, 66, 69, 71, 73,
    75, 78, 80, 82, 84, 87, 89, 91, 93, 96, 98, 100, 102, 105, 107, 109, 111, 113, 116, 118,
    120, 122, 124, 127, 129, 131, 133, 136, 138, 140, 142, 144, 147, 149, 151, 153, 157, 159, 162, 164,
    166, 168, 169, 171, 173, 175, 178, 180, 182, 184, 187, 189, 191, 193, 195, 197, 198, 200, 202, 204,
    206, 208, 210, 211, 213, 215, 216, 218, 220, 221, 223, 225, 227, 228, 230, 231, 233, 234, 236, 238,
    239, 241, 242, 244, 245, 247, 248, 250, 252, 253, 255, 256, 258, 259, 260, 261, 262, 263, 264, 265,
    266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280, 281, 282, 283, 284, 285,
    286, 287, 288, 289, 290, 291, 292, 293, 293, 294, 295, 296, 297, 298, 299, 300, 301, 302, 302, 303,
    304, 305, 306, 307, 308, 309, 310, 310, 311, 312, 313, 314, 315, 316, 317, 318, 319, 319, 320, 321,
    322, 323, 324, 325, 326, 327, 328, 328, 329, 330, 331, 332, 333,
)

/** NS' fare for a train journey of `km` along the tracks: fare units = km + 1.5 (see fares.ts). */
fun nsFareCents(km: Double): Int {
    // halves up, as JavaScript's Math.round
    val units = Math.round(km + 1.5).toInt().coerceIn(8, 200)
    return NS_DIMES[units - 8] * 10
}


private fun lengthKm(leg: TransitLeg) = lineLength(leg.shape) / 1000

private fun dutchFareCents(rides: List<TransitLeg>, at: Long): Int? {
    val rates = NL_RATES.lastOrNull { r -> cet(r.from) <= at } ?: return null
    var cents = 0.0
    var railKm = 0.0
    var localEnd: Long? = null
    for (leg in rides) {
        when (leg.vehicle) {
            VehicleKind.TRAIN -> {
                railKm += lengthKm(leg)
                localEnd = null
            }
            VehicleKind.BUS, VehicleKind.TRAM, VehicleKind.SUBWAY -> {
                if (railKm > 0) cents += nsFareCents(railKm)
                railKm = 0.0
                if (localEnd == null || leg.start - localEnd > NL_TRANSFER_MS) cents += rates.baseCents
                cents += lengthKm(leg) * rates.kmCents
                localEnd = leg.end
            }
            else -> return null
        }
    }
    if (railKm > 0) cents += nsFareCents(railKm)
    return (cents / 10).roundToInt() * 10
}

private class Single(val ticket: String, val districts: List<String>, val prices: List<Pair<String, Int>>)

/**
 * Single tickets by the district part of DELFI's stop ids ("de:11000:…" is Berlin): the whole
 * city is in one fare zone (Berlin AB, Hamburg AB, Munich's zone M; Potsdam is in Berlin C).
 * Full adult fare, each from its date (VBB, hvv, MVV price lists 2026 and 2027).
 */
private val DE_SINGLES = listOf(
    Single("Berlin AB", listOf("11000"), listOf("2026-01-01" to 400)),
    Single("Berlin ABC", listOf("11000", "12054"), listOf("2026-01-01" to 500, "2027-01-01" to 520)),
    Single("Hamburg AB", listOf("02000"), listOf("2026-01-01" to 410)),
    Single("München Zone M", listOf("09162"), listOf("2026-01-01" to 420)),
)
private val DE_FARES_UNTIL = cet("2028-01-01")
private val DISTRICT = Regex("^[a-z0-9-]+_de:(\\d{5}):", RegexOption.IGNORE_CASE)

private fun district(stop: TransitStop): String? = DISTRICT.find(stop.stopId.orEmpty())?.groupValues?.get(1)

private fun germanSingle(rides: List<TransitLeg>, at: Long): Fare? {
    if (at >= DE_FARES_UNTIL) return null
    val districts = rides.flatMap { l -> listOf(district(l.from), district(l.to)) }.toSet()
    // the first ticket whose districts hold every stop (Berlin AB before ABC)
    val single = DE_SINGLES.firstOrNull { s -> districts.all { d -> d != null && d in s.districts } }
    // a trip only within Potsdam has a Potsdam ticket of its own
    if (single == null || single.districts.first() !in districts) return null
    val price = single.prices.lastOrNull { (from, _) -> cet(from) <= at } ?: return null
    return Fare.Single(price.second, single.ticket)
}

private class OwnFare(val country: String, val agency: Regex? = null, val line: Regex? = null)

/**
 * Lines with fares of their own, where the rules above are wrong: no fare at all for a trip with
 * one. The place to add a line that turns out wrong (MOTIS' mode can't tell these apart).
 */
private val OWN_FARES = listOf(
    // international and open-access trains in the Netherlands
    OwnFare("nl", agency = Regex("^(ns international|govolta|eurobahn|vias|bentheimer|flix)", RegexOption.IGNORE_CASE)),
    // a supplement between Schiphol and Rotterdam
    OwnFare("nl", line = Regex("^(intercity direct|icd(?![a-z]))", RegexOption.IGNORE_CASE)),
    // night buses: flat fares (GVB: €5.70 in 2026)
    OwnFare("nl", line = Regex("^N ?\\d")),
    // heritage railways and museum trams
    OwnFare("nl", agency = Regex("miljoenenlijn|museum", RegexOption.IGNORE_CASE)),
    // buses replacing trains ("Snelbus ipv trein"): NS charges the train fare
    OwnFare("nl", line = Regex("ipv trein", RegexOption.IGNORE_CASE)),
    // mountain, island and heritage railways and museum trams the Deutschlandticket doesn't
    // cover, private buses outside the transport association (airport buses in the VRN)
    OwnFare(
        "de",
        agency = Regex(
            "^(bayerische zugspitzbahn|harzer schmalspurbahn|chiemseebahn|autozug sylt|bahntouristikexpress|traditionsverein|private nicht im vrn)|museum|dampfeisenbahn|molli|wendelstein|brohltal",
            RegexOption.IGNORE_CASE,
        ),
    ),
    // SDG's steam railways that DELFI lists under "DB-Nahverkehr"
    OwnFare("de", line = Regex("^(weißeritztalbahn|lößnitzgrundbahn)$", RegexOption.IGNORE_CASE)),
    // airport buses with fares of their own (Dortmund)
    OwnFare("de", line = Regex("^airport(express|shuttle)$", RegexOption.IGNORE_CASE)),
)

private fun ownFare(leg: TransitLeg, country: String) = OWN_FARES.any { o ->
    o.country == country &&
        (o.agency?.containsMatchIn(leg.agency.orEmpty()) == true || o.line?.containsMatchIn(leg.line.orEmpty()) == true)
}

/** All of it on local transport in Germany, as far as known. */
fun deutschlandticketCovers(it: TransitItinerary): Boolean =
    isCovered(itineraryFare(it))

private fun isCovered(fare: Fare?) = fare is Fare.Deutschlandticket || fare is Fare.Single

/**
 * With stops on the way: a ticket per section. Whether a single one is still valid after a stay no
 * open data says, so where the Deutschlandticket covers all, that is what is said.
 */
private fun fareOfSections(trip: TransitItinerary, sections: List<TransitSection>): Fare? {
    if (sections.any { it.missing }) return null
    val fares = trip.parts.filter { legs -> legs.any { it.kind == LegKind.TRANSIT } }
        .map { itineraryFare(trip.copy(legs = it, sections = null)) ?: return null }
    return when {
        fares.isEmpty() -> null
        fares.all { it is Fare.Free } -> Fare.Free
        fares.all(::isCovered) -> Fare.Deutschlandticket
        fares.all { it is Fare.Estimate } -> Fare.Estimate(fares.sumOf { (it as Fare.Estimate).cents })
        else -> null
    }
}

fun itineraryFare(it: TransitItinerary): Fare? {
    it.sections?.let { sections -> return fareOfSections(it, sections) }
    // a shared bike or scooter costs money of its own: no "free"
    if (it.legs.any { l -> l.kind == LegKind.RENTAL }) return null
    val rides = it.legs.filter { l -> l.kind == LegKind.TRANSIT }
    if (rides.isEmpty() || rides.any { l -> l.mode == null || l.mode in LONG_DISTANCE_MODES }) return null
    val country = rides.flatMap { l -> listOf(stopCountry(l.from), stopCountry(l.to)) }.toSet().singleOrNull() ?: return null
    if (rides.any { l -> ownFare(l, country) }) return null
    // the price of the day the first ride leaves (not of a walk before midnight)
    val at = rides.first().start
    return when (country) {
        "lu" -> Fare.Free
        "de" -> if (rides.all { l -> l.mode in DEUTSCHLANDTICKET_MODES }) germanSingle(rides, at) ?: Fare.Deutschlandticket else null
        "nl" -> if (at < NL_FARES_UNTIL) dutchFareCents(rides, at)?.let { cents -> Fare.Estimate(cents) } else null
        else -> null
    }
}
