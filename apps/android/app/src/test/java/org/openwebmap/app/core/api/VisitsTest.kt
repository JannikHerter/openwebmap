package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.model.Visit
import java.time.Instant
import java.time.ZoneOffset

/** Port of the web app's directions/visits.test.ts. */
class VisitsTest {
    private fun at(time: String) = Instant.parse("2026-12-28T$time:00Z").toEpochMilli()
    private fun clock(ms: Long) = Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalTime().toString()

    /** Three legs of 30 min, two stops between them. */
    private val legs = listOf(1800.0, 1800.0, 1800.0)
    private fun times(vararg stops: Visit?, planned: PlannedTime? = null) = tripTimes(legs, listOf(null) + stops + null, planned, at("08:00"))
    private fun shown(list: List<StopTime>) = list.map { "${clock(it.arrive)}-${clock(it.leave)}" }

    @Test
    fun `goes on from a stop after the stay there`() {
        val trip = times(Visit(stayMin = 45), null)
        assertEquals(listOf("08:00-08:00", "08:30-09:15", "09:45-09:45", "10:15-10:15"), shown(trip))
        assertEquals(listOf(0, 2700, 0, 0), waits(trip))
    }

    @Test
    fun `waits until the chosen time, or stays longer if it gets there late`() {
        fun leave(time: String) = shown(times(Visit(stayMin = 45, leaveAfter = at(time)), null))[1]
        assertEquals("08:30-10:00", leave("10:00"))
        assertEquals("08:30-09:15", leave("09:00"))
    }

    @Test
    fun `says how late it is at a stop, from a minute on`() {
        fun late(time: String) = times(null, Visit(arriveBy = at(time)))[2].lateS
        assertEquals(720, late("08:48"))
        assertNull(late("09:00"))
    }

    @Test
    fun `leaves in time for the destination and for the stops on the way`() {
        val noon = PlannedTime(at("12:00"), arriveBy = true)
        assertEquals(
            listOf("09:30-09:30", "10:00-11:00", "11:30-11:30", "12:00-12:00"),
            shown(times(Visit(stayMin = 60), null, planned = noon)),
        )
        // there by nine: earlier from home, and longer at the stop
        assertEquals(
            listOf("08:30-08:30", "09:00-11:00", "11:30-11:30", "12:00-12:00"),
            shown(times(Visit(stayMin = 60, arriveBy = at("09:00")), null, planned = noon)),
        )
        // a stop it may not leave in time makes it late at the destination
        assertEquals(1800, times(Visit(leaveAfter = at("11:30")), null, planned = noon).last().lateS)
    }

    @Test
    fun `ignores what the start and the destination had as stops`() {
        val own = Visit(60, at("20:00"), at("01:00"))
        assertEquals(listOf("08:00-08:00", "08:10-08:10"), shown(tripTimes(listOf(600.0), listOf(own, own), null, at("08:00"))))
    }

    @Test
    fun `a drive under way arrives after the stays ahead`() {
        fun ahead(legsS: List<Double>, visits: List<Visit?>, stops: Int) = shown(timesAhead(2700.0, legsS, visits, stops, at("08:00")))
        val behind = Visit(stayMin = 600)
        // one stop behind, 15 min to the next
        val now = listOf("08:00-08:00", "08:15-09:00", "09:30-09:30")
        assertEquals(now, ahead(legs, listOf(null, behind, Visit(stayMin = 45), null), 1))
        // asking for a new route: the trip has only what is ahead already
        assertEquals(now, ahead(legs, listOf(null, Visit(stayMin = 45), null), 1))
        assertEquals("12:30-12:30", ahead(legs, listOf(null, behind, Visit(leaveAfter = at("12:00")), null), 1).last())
        // nothing known of the legs: what is left
        assertEquals(listOf("08:00-08:00", "08:45-08:45"), ahead(emptyList(), listOf(null, behind, null), 1))
    }

    @Test
    fun `shared links keep the visits of the stops on the way`() {
        val visits = listOf(null, Visit(stayMin = 45, leaveAfter = at("10:00")), Visit(arriveBy = at("12:30")), Visit(stayMin = 5))
        val params = visitParams(visits)
        assertEquals(listOf("stay" to "1-45", "after" to "1-2026-12-28T10:00Z", "by" to "2-2026-12-28T12:30Z"), params)
        assertEquals(listOf(visits[1], visits[2], null), listOf(1, 2, 3).map { visitFrom(params.toMap(), it) })
    }

    @Test
    fun `shared links leave out what can't be`() {
        for (stay in listOf("", "1", "1-", "1--5", "1-1.5", "1-99999", "11-30", "x")) assertNull(visitFrom(mapOf("stay" to stay, "after" to "1-soon"), 1))
    }

    @Test
    fun `by public transport one is at the stops when the connections are, late where one has to be somewhere`() {
        val sections = listOf(TransitSection(0, at("08:04"), at("08:29")), TransitSection(1, at("09:33"), at("09:52")))
        val trip = sectionTimes(sections, listOf(null, Visit(arriveBy = at("08:20")), null), PlannedTime(at("09:50"), arriveBy = true))
        assertEquals(listOf("08:04-08:04", "08:29-09:33", "09:52-09:52"), shown(trip))
        assertEquals(listOf(null, 540, 120), trip.map { it.lateS })
        assertEquals(listOf(null, null, null), sectionTimes(sections, emptyList(), PlannedTime(at("08:00"), arriveBy = false)).map { it.lateS })
    }
}
