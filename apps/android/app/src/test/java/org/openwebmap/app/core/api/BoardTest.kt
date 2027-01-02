package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The same cases as the web app's transit/board.test.ts. */
class BoardTest {
    private val now = 1_798_473_600_000
    private val min = 60_000L

    private fun row(vehicle: VehicleKind, service: String, inMin: Int = 0) = Departure(
        tripId = "", stationId = null, scheduled = 0, expected = now + inMin * min, realTime = false, line = service,
        headsign = "", vehicle = vehicle, color = "", textColor = "", stopName = "",
    )

    private fun names(rows: List<BoardLine>) = rows.map { it.service }

    @Test
    fun `collects the lines of every answer, by kind and number`() {
        val first = withLines(emptyList(), listOf(row(VehicleKind.BUS, "601"), row(VehicleKind.TRAIN, "S 11"), row(VehicleKind.TRAIN, "S 2")))
        assertEquals(listOf("S 2", "S 11", "601"), names(first))
        // an answer with only trams, one line of them twice, one without a name
        val trams = listOf(row(VehicleKind.TRAM, "61"), row(VehicleKind.TRAM, "61"), row(VehicleKind.TRAM, ""))
        val all = withLines(first, trams)
        assertEquals(listOf("S 2", "S 11", "61", "601"), names(all))
        assertEquals(listOf(VehicleKind.TRAIN, VehicleKind.TRAM, VehicleKind.BUS), kindsOf(all))
        assertEquals(all, withLines(all, trams))
        // bus 61 isn't tram 61
        assertEquals(5, withLines(all, listOf(row(VehicleKind.BUS, "61"))).size)
    }

    @Test
    fun `shows only the kind and line chosen`() {
        val rows = listOf(row(VehicleKind.TRAIN, "ICE"), row(VehicleKind.TRAM, "61"), row(VehicleKind.BUS, "61"), row(VehicleKind.BUS, "601"))
        assertEquals(rows.drop(2), boardRows(rows, BoardFilter(kind = VehicleKind.BUS), now))
        assertEquals(listOf(rows[1]), boardRows(rows, BoardFilter(line = BoardLine(VehicleKind.TRAM, "61")), now))
        assertEquals(rows, boardRows(rows, BoardFilter(), now))
    }

    @Test
    fun `drops what has left, unless a time was chosen`() {
        val rows = listOf(row(VehicleKind.BUS, "1", -5), row(VehicleKind.BUS, "2", -1), row(VehicleKind.BUS, "3", 4))
        assertEquals(rows.drop(1), boardRows(rows, BoardFilter(), now))
        assertEquals(rows, boardRows(rows, BoardFilter(time = now - 10 * min), now))
    }

    @Test
    fun `asks for more rows once those it has are shown, and for one line`() {
        assertEquals(60, rowsToAsk(12, BoardFilter()))
        assertEquals(60, rowsToAsk(60, BoardFilter(kind = VehicleKind.TRAIN)))
        assertEquals(150, rowsToAsk(84, BoardFilter()))
        assertEquals(150, rowsToAsk(12, BoardFilter(line = BoardLine(VehicleKind.BUS, "601"))))
    }

    @Test
    fun `offers more while there is more`() {
        assertEquals(36, nextLimit(12, 58, 58, 60))
        // all shown: more has to be asked for
        assertEquals(84, nextLimit(60, 58, 58, 60))
        // the end of the timetable, and the most the server gives
        assertNull(nextLimit(12, 9, 9, 60))
        assertNull(nextLimit(156, 150, 150, 150))
    }
}
