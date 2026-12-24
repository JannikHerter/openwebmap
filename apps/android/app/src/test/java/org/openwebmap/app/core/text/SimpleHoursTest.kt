package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.TimeZone

private val BERLIN = java.time.ZoneId.of("Europe/Berlin")

/** Ports apps/web/src/place/simpleHours.test.ts (there checked against the opening_hours library), plus overnight ranges (nights.test.ts). */
class SimpleHoursTest {
    private val simple = listOf(
        "24/7",
        "Mo-Fr 08:00-18:00",
        "Mo-Fr 08:00-12:00,13:00-17:30; Sa 09:00-14:00",
        "Mo-Sa 10:00-20:00; Su off",
        "Mo-Su 00:00-24:00",
        "Tu-Th 11:30-14:00,17:30-22:00; Fr-Su 11:30-23:00",
        "Fr-Mo 09:00-17:00",
        "Mo,We,Fr 09:00-12:00",
        "Mo-Fr 07:00-19:00; We 07:00-13:00",
        "10:00-18:00",
        "Mo-Fr 22:00-02:00",
    )
    private val complex = listOf(
        "Mo-Fr 08:00-18:00; PH off",
        "Mo-Fr 22:00-22:00",
        "Fr 18:00-49:00",
        "Oct 28-Feb 25 Mo-Fr,PH 09:00-16:30",
        "Oct 28-Feb 25 Mo-Su,PH 09:00-16:30; PH off",
        "Oct 28-Feb 30 09:00-16:30",
        "Oct 28-Feb 25 09:00-16:30; Mar-Sep sunrise-sunset",
        "Mo-Fr 08:00-18:00 \"by appointment\"",
        "Mo-Fr 08:00+",
        "Th 20:00+; Fr 21:00+",
        "Mo-Su 18:00-02:00; PH off",
        "Mo-Su 18:00-02:00, Tu off",
        "Mo 10:00-12:00, Tu 10:00-12:00",
        "sunrise-sunset",
        "Mo-Fr 08:00-18:00 || closed",
        "",
    )

    /** 2026-11-23 is a Monday. */
    private fun at(day: Int, hour: Int, minute: Int = 0): Calendar =
        GregorianCalendar(TimeZone.getTimeZone("Europe/Berlin")).apply {
            clear()
            set(2026, Calendar.NOVEMBER, day, hour, minute)
        }

    @Test
    fun `reads the simple values and leaves everything else alone`() {
        for (v in simple) assertNotNull(v, simpleSchedule(v))
        for (v in complex) assertNull(v, simpleSchedule(v))
    }

    @Test
    fun `Berlin Zoo closes at half past four in winter and changes hours with the season`() {
        // OSM way 9393789, also checked with the web parser in openingHours.test.ts.
        val zoo = simpleSchedule(
            "Oct 28-Feb 25 Mo-Su,PH 09:00-16:30; Feb 26-Mar 24 Mo-Su,PH 09:00-18:00; " +
                "Mar 26-Sep 22 Mo-Su,PH 09:00-18:30; Sep 23-Oct 27 Mo-Su,PH 09:00-18:00",
        )!!
        fun berlin(time: String) = placeNow(BERLIN, java.time.OffsetDateTime.parse(time).toInstant().toEpochMilli())
        val morning = berlin("2026-12-20T10:35+01:00")
        val closing = berlin("2026-12-20T16:30+01:00")
        assertTrue(openAt(zoo, morning))
        assertEquals(closing.timeInMillis, nextChange(zoo, morning))
        assertFalse(openAt(zoo, closing))
        assertEquals(berlin("2026-12-21T09:00+01:00").timeInMillis, nextChange(zoo, closing))
        assertTrue(openAt(zoo, berlin("2027-01-01T10:00+01:00")))
        val days = weekAhead(zoo, berlin("2027-02-25T10:00+01:00"))
        assertEquals(listOf(9 * 60 until 16 * 60 + 30), days[0].ranges)
        assertEquals(listOf(9 * 60 until 18 * 60), days[1].ranges)
        // The tag skips March 25. Don't extend the preceding season into that day.
        assertEquals(
            berlin("2027-03-26T09:00+01:00").timeInMillis,
            nextChange(zoo, berlin("2027-03-24T18:00+01:00")),
        )
    }

    @Test
    fun `the next season must start inside the web parser's eight-day horizon`() {
        val hours = simpleSchedule("Jan-Mar 09:00-18:00")!!
        val opening = java.time.Instant.parse("2027-01-01T08:00:00Z").toEpochMilli()
        val eightDaysBefore = placeNow(BERLIN, java.time.Instant.parse("2026-12-24T08:00:00Z").toEpochMilli())
        assertNull(nextChange(hours, eightDaysBefore))
        eightDaysBefore.add(Calendar.MINUTE, 1)
        assertEquals(opening, nextChange(hours, eightDaysBefore))
    }

    @Test
    fun `a winter night runs into the first day of the next season`() {
        val hours = simpleSchedule("Oct-Mar Mo-We 18:00-02:00")!!
        val lastNight = placeNow(BERLIN, java.time.Instant.parse("2027-03-31T20:00:00Z").toEpochMilli())
        assertEquals(java.time.Instant.parse("2027-04-01T00:00:00Z").toEpochMilli(), nextChange(hours, lastNight))
        assertEquals(listOf(0 until 120), weekAhead(hours, lastNight)[1].ranges)
    }

    @Test
    fun `knows whether a place is open`() {
        val week = simpleSchedule("Mo-Fr 08:00-12:00,13:00-17:30; Sa 09:00-14:00")!!
        assertTrue(openAt(week, at(23, 8)))
        assertFalse(openAt(week, at(23, 7, 59)))
        assertFalse(openAt(week, at(23, 12)))
        assertTrue(openAt(week, at(23, 17, 29)))
        assertFalse(openAt(week, at(23, 17, 30)))
        assertTrue(openAt(week, at(28, 13, 59)))
        assertFalse(openAt(week, at(29, 10)))
        assertTrue(openAt(simpleSchedule("24/7")!!, at(29, 3)))
        // a later rule replaces the earlier one for its day
        val wednesday = simpleSchedule("Mo-Fr 07:00-19:00; We 07:00-13:00")!!
        assertFalse(openAt(wednesday, at(25, 15)))
        assertTrue(openAt(wednesday, at(26, 15)))
        // over the weekend
        val weekend = simpleSchedule("Fr-Mo 09:00-17:00")!!
        assertTrue(openAt(weekend, at(29, 10)))
        assertFalse(openAt(weekend, at(24, 10)))
    }

    @Test
    fun `finds when that changes next`() {
        val week = simpleSchedule("Mo-Fr 08:00-12:00,13:00-17:30; Sa 09:00-14:00")!!
        assertEquals(at(23, 12).timeInMillis, nextChange(week, at(23, 9)))
        assertEquals(at(23, 13).timeInMillis, nextChange(week, at(23, 12, 30)))
        // Saturday afternoon: Monday morning
        assertEquals(at(30, 8).timeInMillis, nextChange(week, at(28, 15)))
        // always open: it never changes
        assertNull(nextChange(simpleSchedule("24/7")!!, at(23, 9)))
        // open until midnight and from midnight on: the change is the end of the last day
        val late = simpleSchedule("Mo-Su 00:00-24:00")!!
        assertNull(nextChange(late, at(23, 9)))
        assertEquals(at(24, 0).timeInMillis, nextChange(simpleSchedule("Mo 10:00-24:00")!!, at(23, 11)))
    }

    /** A week as the opening_hours library's open intervals per day, Monday first (24:00 for midnight). */
    private fun days(schedule: HoursSchedule) = weekAhead(schedule, at(23, 0)).joinToString(" | ") { day ->
        day.ranges.joinToString(",") { "${hoursClock(it.first)}-${hoursClock(it.last + 1)}" }.ifEmpty { "-" }
    }

    @Test
    fun `a night runs into the next day, whatever that day's own rule says`() {
        // the web app's answers for each calendar day of a week (place/nights.ts)
        val web = mapOf(
            "Fr 18:00-02:00" to "- | - | - | - | 18:00-24:00 | 00:00-02:00 | -",
            "Mo-Fr 22:00-00:00" to "22:00-24:00 | 22:00-24:00 | 22:00-24:00 | 22:00-24:00 | 22:00-24:00 | - | -",
            "Mo-Fr 22:00-02:00" to "22:00-24:00 | 00:00-02:00,22:00-24:00 | 00:00-02:00,22:00-24:00 | 00:00-02:00,22:00-24:00 | 00:00-02:00,22:00-24:00 | 00:00-02:00 | -",
            "Tu-Th 18:00-01:00; Fr-Sa 18:00-02:00" to "- | 18:00-24:00 | 00:00-01:00,18:00-24:00 | 00:00-01:00,18:00-24:00 | 00:00-01:00,18:00-24:00 | 00:00-02:00,18:00-24:00 | 00:00-02:00",
            // Monday's night lasts until two, and there is no Tuesday's
            "Mo-Su 18:00-02:00; Tu off" to "00:00-02:00,18:00-24:00 | 00:00-02:00 | 18:00-24:00 | 00:00-02:00,18:00-24:00 | 00:00-02:00,18:00-24:00 | 00:00-02:00,18:00-24:00 | 00:00-02:00,18:00-24:00",
            "Mo-Su 18:00-02:00; Fr 10:00-12:00" to "00:00-02:00,18:00-24:00 | 00:00-02:00,18:00-24:00 | 00:00-02:00,18:00-24:00 | 00:00-02:00,18:00-24:00 | 00:00-02:00,10:00-12:00 | 18:00-24:00 | 00:00-02:00,18:00-24:00",
            "Fr 18:00-02:00; Sa 10:00-14:00" to "- | - | - | - | 18:00-24:00 | 00:00-02:00,10:00-14:00 | -",
            "Fr-Sa 18:00-05:00; Fr 18:00-01:00" to "- | - | - | - | 18:00-24:00 | 00:00-01:00,18:00-24:00 | 00:00-05:00",
            "Th 18:00-26:00; Fr 18:00-24:00" to "- | - | - | 18:00-24:00 | 00:00-02:00,18:00-24:00 | - | -",
            // days round the clock, and hours of their own after midnight
            "Fr 00:00-24:00; Sa 10:00-02:00; Su 12:00-20:00" to "- | - | - | - | 00:00-24:00 | 10:00-24:00 | 00:00-02:00,12:00-20:00",
            "Th 18:00-02:00; Fr 00:00-24:00" to "- | - | - | 18:00-24:00 | 00:00-24:00 | - | -",
            "Th 18:00-02:00; Fr 00:00-04:00,20:00-22:00" to "- | - | - | 18:00-24:00 | 00:00-04:00,20:00-22:00 | - | -",
            "Mo-Fr 09:00-18:00; Sa 09:00-14:00" to "09:00-18:00 | 09:00-18:00 | 09:00-18:00 | 09:00-18:00 | 09:00-18:00 | 09:00-14:00 | -",
            "Sa 10:00-14:00; Fr 18:00-02:00" to "- | - | - | - | 18:00-24:00 | 00:00-02:00,10:00-14:00 | -",
            "Mo-Th 10:00-22:00; Fr-Sa 10:00-02:00" to "10:00-22:00 | 10:00-22:00 | 10:00-22:00 | 10:00-22:00 | 10:00-24:00 | 00:00-02:00,10:00-24:00 | 00:00-02:00",
            "Su 20:00-03:00" to "00:00-03:00 | - | - | - | - | - | 20:00-24:00",
            "Fr 18:00-26:00" to "- | - | - | - | 18:00-24:00 | 00:00-02:00 | -",
            "Mo-Fr 10:00-25:30" to "10:00-24:00 | 00:00-01:30,10:00-24:00 | 00:00-01:30,10:00-24:00 | 00:00-01:30,10:00-24:00 | 00:00-01:30,10:00-24:00 | 00:00-01:30 | -",
            "Sa 22:00-30:00" to "- | - | - | - | - | 22:00-24:00 | 00:00-06:00",
            "Fr 18:00-48:00" to "- | - | - | - | 18:00-24:00 | 00:00-24:00 | -",
            "Su 20:00-27:00; Mo 10:00-12:00" to "00:00-03:00,10:00-12:00 | - | - | - | - | - | 20:00-24:00",
            "Mo-Fr 12:00-14:00,18:00-01:00" to "12:00-14:00,18:00-24:00 | 00:00-01:00,12:00-14:00,18:00-24:00 | 00:00-01:00,12:00-14:00,18:00-24:00 | 00:00-01:00,12:00-14:00,18:00-24:00 | 00:00-01:00,12:00-14:00,18:00-24:00 | 00:00-01:00 | -",
        )
        for ((value, expected) in web) assertEquals(value, expected, days(simpleSchedule(value)!!))
        // at 01:00 on Saturday a bar open on Friday until 02:00 is open, and closes at 02:00
        val bar = simpleSchedule("Fr 18:00-02:00")!!
        assertTrue(openAt(bar, at(28, 1)))
        assertFalse(openAt(bar, at(28, 2)))
        assertEquals(at(28, 2).timeInMillis, nextChange(bar, at(27, 19)))
        assertEquals(at(28, 2).timeInMillis, nextChange(bar, at(28, 1)))
        // Friday at half past midnight is still Thursday's night
        val weekend = simpleSchedule("Tu-Th 18:00-01:00; Fr-Sa 18:00-02:00")!!
        assertTrue(openAt(weekend, at(27, 0, 30)))
        assertEquals(at(27, 1).timeInMillis, nextChange(weekend, at(26, 19)))
        val tuesdayOff = simpleSchedule("Mo-Su 18:00-02:00; Tu off")!!
        assertEquals(at(24, 2).timeInMillis, nextChange(tuesdayOff, at(23, 19)))
        assertFalse(openAt(tuesdayOff, at(25, 0, 30)))
    }

    @Test
    fun `the place's clock and the week from today on`() {
        // 23:30 in London is half past midnight on Saturday in Cologne
        val now = placeNow(BERLIN, java.time.Instant.parse("2026-12-04T23:30:00Z").toEpochMilli())
        assertEquals(Calendar.SATURDAY, now.get(Calendar.DAY_OF_WEEK))
        assertEquals(0, now.get(Calendar.HOUR_OF_DAY))
        val week = simpleSchedule("Mo-Fr 08:00-18:00; Sa 09:00-14:00")!!
        val days = weekAhead(week, now)
        assertEquals(7, days.size)
        assertEquals(Calendar.SATURDAY, days[0].dayOfWeek)
        assertEquals(listOf(true, false, false, false, false, false, false), days.map { it.today })
        assertEquals(listOf(9 * 60 until 14 * 60), days[0].ranges)
        assertEquals(emptyList<IntRange>(), days[1].ranges)
        assertEquals("08:00", hoursClock(8 * 60))
        assertEquals("24:00", hoursClock(24 * 60))
    }
}
