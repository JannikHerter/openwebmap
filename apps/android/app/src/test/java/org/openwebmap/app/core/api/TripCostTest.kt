package org.openwebmap.app.core.api

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.CarFuel
import java.time.Instant
import java.util.Locale

/** The same cases as the web app's directions/tripCost.test.ts. The prices are made up. */
class TripCostTest {
    private fun plain(text: String) = text.replace(Regex("[\u00a0\u202f]"), " ")
    private fun cost(low: Double, high: Double, price: Double, currency: String, locale: Locale, people: Int = 1) =
        plain(formatCost(costOf(Span(low, high), price, people), currency, locale))
    private fun at(day: String) = Instant.parse("${day}T00:00:00Z").toEpochMilli()

    @Test
    fun `keeps two digits that count, and a range stays one`() {
        assertEquals(Span(11.0, 11.0), costOf(Span(6.1, 6.1), 1.789))
        assertEquals(Span(6.8, 9.2), costOf(Span(17.0, 23.0), 0.4))
        assertEquals(Span(110.0, 120.0), costOf(Span(54.0, 61.0), 1.96))
        // both as exact as the higher one: not €9.60–12
        assertEquals(Span(10.0, 12.0), costOf(Span(24.0, 30.0), 0.4))
        assertEquals(Span(9.9, 9.9), costOf(Span(5.55, 5.55), 1.789))
        assertEquals(Span(10.0, 10.0), costOf(Span(5.57, 5.57), 1.789))
        assertEquals(Span(0.04, 0.04), costOf(Span(0.02, 0.02), 1.789))
        // shared from the exact cost, not from the rounded one
        assertEquals(Span(3.6, 3.6), costOf(Span(6.1, 6.1), 1.789, 3))
    }

    @Test
    fun `writes the price's currency in the language's format`() {
        assertEquals("€11", cost(6.1, 6.1, 1.789, "EUR", Locale.UK))
        assertEquals("11 €", cost(6.1, 6.1, 1.789, "EUR", Locale.GERMANY))
        assertEquals("€6.80–9.20", cost(17.0, 23.0, 0.4, "EUR", Locale.UK))
        assertEquals("6,80–9,20 €", cost(17.0, 23.0, 0.4, "EUR", Locale.GERMANY))
        assertEquals("£10–12", cost(24.0, 30.0, 0.4, "GBP", Locale.UK))
        assertEquals("4.600 HUF", cost(7.6, 7.6, 598.9, "HUF", Locale.GERMANY))
        assertEquals("5,20 CHF", cost(6.1, 6.1, 1.71, "CHF", Locale.GERMANY, 2))
        assertEquals("1,789 €", plain(formatUnitPrice(1.789, "EUR", Locale.GERMANY)))
        assertEquals("€0.35", plain(formatUnitPrice(0.35, "EUR", Locale.UK)))
    }

    private val saved = OwnPrice(1.7, "CHF", at("2026-03-01"))

    @Test
    fun `ignores what can't be a price`() {
        val prices = TripPrices(petrol = saved)
        assertEquals(saved, prices.own(CarFuel.HYBRID.paid))
        assertNull(prices.own(PaidEnergy.DIESEL))
        for (wrong in listOf(saved.copy(price = 0.0), saved.copy(price = 1e9), saved.copy(currency = "€"))) {
            assertNull(TripPrices(petrol = wrong).own(PaidEnergy.PETROL))
        }
        assertEquals(listOf(1, 4, 1), listOf(0, 4, 10).map { TripPrices(people = it).heads })
        // what a newer version saves beside it doesn't lose the price
        val json = Json { ignoreUnknownKeys = true }
        assertEquals(prices, json.decodeFromString<TripPrices>("""{"petrol":{"price":1.7,"currency":"CHF","at":${saved.at}},"gas":1}"""))
    }

    @Test
    fun `knows an old price`() {
        assertFalse(saved.isOld(at("2026-08-27")))
        assertTrue(saved.isOld(at("2026-08-29")))
    }

    @Test
    fun `offers the currency used before, else the country's`() {
        assertEquals("CHF", currencyFor(TripPrices(petrol = saved), PaidEnergy.ELECTRIC, "de"))
        assertEquals("GBP", currencyFor(TripPrices(), PaidEnergy.PETROL, "gb"))
        assertEquals("GEL", currencyFor(TripPrices(), PaidEnergy.PETROL, "ge"))
        assertEquals("EUR", currencyFor(TripPrices(), PaidEnergy.PETROL, "bg"))
        assertEquals("EUR", currencyFor(TripPrices(), PaidEnergy.PETROL, null))
    }

    private fun station(id: String, prices: FuelPrices, country: String? = "fr", source: String = "fr", served: List<String> = emptyList()) =
        FuelStation(id, lngLat = listOf(2.3, 48.9), prices = prices, country = country, source = source, served = served)

    private val answer = FuelResponse(
        stations = listOf(
            station("a", mapOf("e10" to 2.1, "e5" to 2.2, "diesel" to 1.9)),
            station("b", mapOf("e10" to 1.8, "diesel" to 1.7)),
            station("c", mapOf("e10" to 1.9)),
            station("d", mapOf("e10" to 1.2), served = listOf("e10")),
            station("e", mapOf("e10" to 1.1), country = "it", source = "it"),
            // MTS-K's: no publisher in the answer
            station("f", mapOf("e10" to 1.0), country = null, source = "mtsk"),
        ),
        max = listOf(FuelMaxPrices("be", mapOf("e10" to 1.8, "diesel" to 2.0), source = "statbel")),
        sources = mapOf("fr" to FuelSource("A"), "it" to FuelSource("B")),
    )

    @Test
    fun `takes the middle price of the country's stations`() {
        val petrol = checkNotNull(openPrice(answer, PaidEnergy.PETROL, "fr"))
        assertEquals(1.9, petrol.price, 0.0)
        assertEquals("c", petrol.station?.id)
        assertEquals("A", petrol.source?.name)
        // of two the lower one: a price somebody really asks
        assertEquals("b", openPrice(answer, PaidEnergy.DIESEL, "fr")?.station?.id)
        assertEquals(1.1, openPrice(answer, PaidEnergy.PETROL, "it")?.price)
    }

    @Test
    fun `falls back to E5, then to the maximum price, and knows none elsewhere`() {
        val e5 = answer.copy(stations = listOf(station("a", mapOf("e5" to 2.2, "diesel" to 1.9))))
        assertEquals("e5", openPrice(e5, PaidEnergy.PETROL, "fr")?.kind)
        val cap = checkNotNull(openPrice(answer, PaidEnergy.DIESEL, "be"))
        assertEquals(2.0, cap.price, 0.0)
        assertEquals("be", cap.max?.country)
        assertNull(openPrice(answer, PaidEnergy.PETROL, "de"))
        assertNull(openPrice(answer, PaidEnergy.PETROL, null))
        assertNull(openPrice(answer, PaidEnergy.ELECTRIC, "fr"))
        // an older server names no publishers
        assertNull(openPrice(answer.copy(sources = emptyMap()), PaidEnergy.PETROL, "fr"))
    }

    @Test
    fun `never takes pounds for euros`() {
        val pounds = answer.copy(
            stations = listOf(station("g", mapOf("e10" to 1.4), country = "gb", source = "gb")),
            sources = mapOf("gb" to FuelSource("C")),
        )
        assertNull(openPrice(pounds, PaidEnergy.PETROL, "gb"))
        val uk = pounds.stations.single().copy(id = "h", currency = "GBP", prices = mapOf("e10" to 1.539))
        val mixed = pounds.copy(stations = pounds.stations + uk)
        val price = checkNotNull(openPrice(mixed, PaidEnergy.PETROL, "gb"))
        assertEquals(1.539, price.price, 0.0)
        assertEquals("GBP", price.currency)
        assertNull(openPrice(mixed, PaidEnergy.PETROL, "fr"))
    }

    @Test
    fun `asks for a rounded box around the start`() {
        val box = boxAtStart(LngLat(2.3522, 48.8566))
        assertEquals(box, boxAtStart(LngLat(2.4449, 48.9)))
        assertEquals(listOf("2.25000,48.75000,2.55000,49.05000"), box.feedBoxes())
    }
}
