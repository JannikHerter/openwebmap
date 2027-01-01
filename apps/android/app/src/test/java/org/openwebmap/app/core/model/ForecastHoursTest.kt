package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.api.ForecastHour
import java.time.Instant

/** The web app's weather/hours.test.ts, ported. */
class ForecastHoursTest {
    private fun hour(time: String, tempC: Double = 8.0, windKph: Double? = null, precipMm: Double? = null, sky: String = "cloudy") =
        ForecastHour("2026-03-10T$time:00Z", tempC, sky, precipMm, windKph)

    private fun at(time: String) = Instant.parse("2026-03-10T$time:00Z").toEpochMilli()

    @Test
    fun `a shower from three to four stands at three, with the temperature and wind of three`() {
        assertEquals(
            listOf(
                // the hour that has begun: its beginning is over, so what its end says
                HourAhead(at("14:00"), 9.0, 10.0, "cloudy", 0.0),
                HourAhead(at("15:00"), 9.0, 10.0, "showers", 1.4),
            ),
            hoursAhead(listOf(hour("15:00", 9.0, 10.0, 0.0), hour("16:00", 7.0, 30.0, 1.4, "showers")), at("14:30")),
        )
    }

    @Test
    fun `as an hour ends the next takes its own values even from a cached answer`() {
        val hours = listOf(hour("15:00", 9.0, 10.0), hour("16:00", 7.0, 30.0, 1.4, "showers"))
        assertEquals(listOf(HourAhead(at("15:00"), 7.0, 30.0, "showers", 1.4)), hoursAhead(hours, at("15:00")))
        assertEquals(emptyList<HourAhead>(), hoursAhead(hours, at("16:00")))
    }

    @Test
    fun `after a missing hour the temperature isn't taken from hours before`() {
        val late = hoursAhead(listOf(hour("15:00", 9.0), hour("18:00", 2.0)), at("14:30")).last()
        assertEquals(HourAhead(at("17:00"), 2.0, null, "cloudy", null), late)
    }

    @Test
    fun `a value the publisher doesn't have stays unknown, it isn't 0`() {
        val (now, next) = hoursAhead(listOf(hour("15:00"), hour("16:00", windKph = 12.0)), at("14:30"))
        assertNull(now.precipMm)
        assertNull(next.precipMm)
        assertNull(next.windKph)
    }

    @Test
    fun `an amount that rounds to 0 mm is a dry hour`() {
        val hours = hoursAhead(listOf(hour("15:00"), hour("16:00", precipMm = 0.04), hour("17:00", precipMm = 0.1)), at("14:30"))
        assertEquals(listOf(false, false, true), hours.map { it.wet })
    }

    @Test
    fun `an hour whose time we can't read is left out`() {
        assertEquals(listOf(at("14:00")), hoursAhead(listOf(ForecastHour("soon"), hour("15:00")), at("14:30")).map { it.start })
    }
}
