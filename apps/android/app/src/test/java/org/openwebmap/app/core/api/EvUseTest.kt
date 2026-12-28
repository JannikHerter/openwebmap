package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import java.time.Instant
import kotlin.math.roundToInt

/** A port of the web app's directions/evUse.test.ts. */
class EvUseTest {
    /** 100 km east on the equator, a vertex every km, at these speeds one after the other. */
    private fun drive(vararg kmh: Int): Route {
        val shape = List(101) { LngLat(it / 111.195, 0.0) }
        val km = 100 / kmh.size
        val maneuvers = kmh.mapIndexed { i, v ->
            Maneuver(1, "", lengthM = km * 1000.0, timeS = km * 3600.0 / v, beginShapeIndex = i * km, endShapeIndex = (i + 1) * km)
        }
        return Route("r", TravelMode.CAR, shape = shape, maneuvers = maneuvers, lengthM = 100_000.0, timeS = maneuvers.sumOf { it.timeS })
    }

    private fun at(tempC: Double) = listOf(Warmth(50_000.0, tempC))
    private val mild = at(20.0)

    /** Kilometres of range in all, for a drive that uses little and one that uses much. */
    private fun range(route: Route, heights: List<Height> = emptyList(), warmth: List<Warmth> = mild) =
        tripUse(route, heights, warmth).let { (it.low.last() / 1000).roundToInt() to (it.high.last() / 1000).roundToInt() }

    @Test
    fun `takes the carmaker's range at 90 kmh in mild weather, give or take a tenth`() {
        assertEquals(90 to 110, range(drive(90)))
    }

    @Test
    fun `uses more the faster the road`() {
        assertEquals(128 to 156, range(drive(130)))
        // each road with its own speed: not the trip's mean
        val low = tripUse(drive(60, 130), warmth = mild).low
        assertTrue(low.last() - low[50] > low[50] * 1.5)
    }

    @Test
    fun `uses more in the cold, and heating counts for longer in slow traffic`() {
        // ADAC (2025): at 0 degrees and 111 km/h on average, 18 cars used 50 % more than the maker says
        val (low, high) = range(drive(111), warmth = at(0.0))
        assertTrue(low < 150 && high > 150)
        // Geotab: 81 % of the range is left at 0 degrees with a heat pump, 71 % without
        fun more(kmh: Int): Pair<Double, Double> {
            val cold = tripUse(drive(kmh), warmth = at(0.0))
            val warm = tripUse(drive(kmh), warmth = mild)
            return cold.low.last() / warm.low.last() to cold.high.last() / warm.high.last()
        }
        assertEquals(1 / 0.81, more(60).first, 0.05)
        assertEquals(1 / 0.71, more(60).second, 0.5)
        assertTrue(more(30).second > more(60).second)
        // and with the air conditioning on
        assertTrue(range(drive(60), warmth = at(35.0)).second > range(drive(60), warmth = at(22.0)).second)
    }

    @Test
    fun `assumes 10 degrees without a forecast`() {
        assertEquals(range(drive(90), warmth = at(10.0)), range(drive(90), warmth = emptyList()))
    }

    @Test
    fun `pays for a climb and gets a part back downhill, but never charges on the way`() {
        val up = listOf(Height(0.0, 200.0), Height(40_000.0, 1200.0))
        // 1000 m: 6 kWh, as much as 39 km
        assertEquals(129 to 149, range(drive(90), up))
        assertEquals(102 to 131, range(drive(90), up + Height(80_000.0, 200.0)))
        val steep = listOf(Height(0.0, 2000.0), Height(20_000.0, 0.0))
        assertEquals(0.0, tripUse(drive(90), steep, mild).low[20], 0.0)
    }

    @Test
    fun `doesn't take bumps in the height data for hills`() {
        val bumps = List(100) { Height(it * 1000.0, 100.0 + it % 2 * 15) }
        assertEquals(0.0, climbM(bumps), 0.0)
        assertEquals(90 to 110, range(drive(90), bumps))
    }

    @Test
    fun `goes by the nearest forecast`() {
        val use = tripUse(drive(90), warmth = listOf(Warmth(25_000.0, 20.0), Warmth(75_000.0, -10.0)))
        val half = use.usedAt(50_000.0)
        assertTrue(half > 54_000)
        assertTrue(use.high.last() - half > half * 1.3)
    }

    @Test
    fun `asks for one place per 200 km, for the time the car is there`() = runTest {
        val shape = drive(100).shape.map { LngLat(it.lon * 5, 0.0) }
        val points = forecastPoints(shape, 18_000.0, 0)
        assertEquals(listOf(83, 250, 417), points.map { (it.alongM / 1000).roundToInt() })
        assertEquals(listOf(50, 150, 250), points.map { (it.timeMs / 60_000.0).roundToInt() })
        assertEquals(emptyList<ForecastPoint>(), forecastPoints(emptyList(), 0.0, 0))
        // where there is none, the others still count
        val hours = List(6) { ForecastHour(Instant.ofEpochSecond(it * 3600L).toString(), it.toDouble()) }
        val trip = drive(100).copy(shape = shape, timeS = 18_000.0)
        val met = warmthAlong(trip, 0) { at -> if (at.lon < 1) null else Forecast("metno", hours = hours) }
        assertEquals(listOf("metno", "metno"), met.map { it.source })
        assertEquals(listOf(250, 417), met.map { (it.alongM / 1000).roundToInt() })
    }

    @Test
    fun `takes the hour's temperature, later the middle of the day's`() {
        val forecast = Forecast(
            hours = listOf(ForecastHour("2026-12-25T09:00:00Z", 3.0), ForecastHour("2026-12-25T10:00:00Z", 5.0)),
            days = listOf(ForecastDay("2026-12-27", minC = -4.0, maxC = 2.0)),
        )
        fun at(time: String) = forecast.tempAt(Instant.parse(time).toEpochMilli())
        assertEquals(5.0, at("2026-12-25T09:40:00Z"))
        assertEquals(-1.0, at("2026-12-27T15:00:00Z"))
        assertNull(at("2027-01-15T15:00:00Z"))
    }
}
