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

/** Ports apps/web/src/place/simpleHours.test.ts (there checked against the opening_hours library). */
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
    )
    private val complex = listOf(
        "Mo-Fr 08:00-18:00; PH off",
        "Mo-Fr 22:00-02:00",
        "Jan-Mar Mo-Fr 10:00-16:00",
        "Mo-Fr 08:00-18:00 \"by appointment\"",
        "Mo-Fr 08:00+",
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

    @Test
    fun `the place's clock and the week from today on`() {
        // 23:30 in London is half past midnight on Saturday in Cologne
        val now = placeNow(java.time.Instant.parse("2026-12-04T23:30:00Z").toEpochMilli())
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
