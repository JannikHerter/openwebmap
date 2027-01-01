package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import java.time.OffsetDateTime

/** What the values mean is tested in Rust (engine/crates/owm-core/tests/hours.rs). Here: clocks, countries and dates. */
class OpeningHoursTest {
    private val cologne = LngLat(6.96, 50.94)
    private fun ms(time: String) = OffsetDateTime.parse(time).toInstant().toEpochMilli()
    private fun hours(value: String, time: String, at: LngLat = cologne, country: String? = null, state: String? = null) =
        Place("1", "Cafe", at, country = country, state = state, tags = mapOf("opening_hours" to value)).openingHours(ms(time), week = true)

    @Test
    fun `says when the state changes, on the place's clock`() {
        val open = checkNotNull(hours("Mo-Fr 08:00-18:00; Sa 09:00-14:00", "2026-12-04T10:00+01:00"))
        assertEquals(OpenState.OPEN, open.state)
        assertEquals(ms("2026-12-04T18:00+01:00"), open.nextChange)
        // 23:30 in London is half past midnight on Saturday in Cologne
        val night = checkNotNull(hours("Mo-Fr 08:00-18:00; Sa 09:00-14:00", "2026-12-04T23:30Z"))
        assertEquals(OpenState.CLOSED, night.state)
        assertEquals(ms("2026-12-05T09:00+01:00"), night.nextChange)
        assertEquals((5..11).toList(), night.week.map { it.date.dayOfMonth })
        assertEquals(listOf(OpenRange(9 * 60, 14 * 60)), night.week[0].ranges)
        assertEquals(emptyList<OpenRange>(), night.week[1].ranges)
        // always open: it never changes
        assertNull(hours("24/7", "2026-12-04T10:00+01:00")?.nextChange)
    }

    @Test
    fun `counts on over the change to summer time`() {
        // Sunday 28 March 2027 has no 02:30
        val bar = checkNotNull(hours("Sa 18:00-04:00", "2027-03-28T01:30+01:00"))
        assertEquals(OpenState.OPEN, bar.state)
        assertEquals(ms("2027-03-28T04:00+02:00"), bar.nextChange)
    }

    @Test
    fun `holidays depend on the country and the state`() {
        val value = "Mo-Su 09:00-18:00; PH off"
        // King's Day: closed in Amsterdam, a normal Tuesday in Cologne. Without a country the borders say it.
        assertEquals(OpenState.CLOSED, hours(value, "2027-04-27T12:00+02:00", LngLat(4.9041, 52.3676))?.state)
        assertEquals(OpenState.OPEN, hours(value, "2027-04-27T12:00+02:00")?.state)
        // Corpus Christi: a holiday in North Rhine-Westphalia, not in Berlin
        assertEquals(OpenState.CLOSED, hours(value, "2027-05-27T12:00+02:00", country = "de", state = "Nordrhein-Westfalen")?.state)
        assertEquals(OpenState.OPEN, hours(value, "2027-05-27T12:00+02:00", LngLat(13.4, 52.52), country = "de", state = "Berlin")?.state)
    }

    @Test
    fun `marks hours that nobody is sure of and gives up on values nobody can read`() {
        val evening = checkNotNull(hours("Mo-Su 18:00+", "2026-12-04T20:00+01:00"))
        assertEquals(OpenState.UNKNOWN, evening.state)
        assertEquals(false, evening.week[0].ranges.last().sure)
        assertNull(hours("ask the neighbours", "2026-12-04T10:00+01:00"))
        assertNull(hours("", "2026-12-04T10:00+01:00"))
        assertNull(Place("1", "Cafe", cologne).openingHours())
        // longer than the request's first buffer
        assertNotNull(hours(List(200) { "Mo-Fr 08:00-18:00" }.joinToString("; "), "2026-12-04T10:00+01:00"))
    }

    @Test
    fun `writes the end of a day as 24 o'clock`() {
        assertEquals("08:00", hoursClock(8 * 60))
        assertEquals("24:00", hoursClock(24 * 60))
    }
}
