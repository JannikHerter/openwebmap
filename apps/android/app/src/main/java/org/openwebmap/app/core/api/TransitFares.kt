package org.openwebmap.app.core.api

import org.openwebmap.app.core.engine.Writer
import org.openwebmap.app.core.engine.askCore
import org.openwebmap.app.core.geo.countryAt
import org.openwebmap.app.core.geo.lineLength

/*
 * What a connection costs, as far as open data lets us say (web: transit/fares.ts).
 * engine/crates/owm-core/src/fares.rs has the rules, the prices and the reasons for them
 * (docs/data-sources/transit.md, "Fares").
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

private fun Writer.stop(stop: TransitStop) {
    text(stop.stopId.orEmpty())
    text(countryAt(stop.lngLat).orEmpty())
}

/** All of a trip with this fare on local transport in Germany, as far as known. */
fun deutschlandticketCovers(fare: Fare?): Boolean = fare is Fare.Deutschlandticket || fare is Fare.Single

fun itineraryFare(it: TransitItinerary): Fare? {
    // a shared bike or scooter costs money of its own: no "free"
    if (it.legs.any { l -> l.kind == LegKind.RENTAL }) return null
    val request = Writer().apply {
        list(it.legs.filter { l -> l.kind == LegKind.TRANSIT }) { l ->
            text(l.mode.orEmpty())
            text(l.agency.orEmpty())
            text(l.line.orEmpty())
            f64(l.start.toDouble())
            f64(l.end.toDouble())
            f64(lineLength(l.shape) / 1000)
            stop(l.from)
            stop(l.to)
        }
    }
    val answer = askCore("fare", request) ?: return null
    val kind = answer.u8()
    val cents = answer.i32()
    return when (kind) {
        1 -> Fare.Free
        2 -> Fare.Deutschlandticket
        3 -> Fare.Estimate(cents)
        4 -> Fare.Single(cents, answer.text())
        else -> null
    }
}
