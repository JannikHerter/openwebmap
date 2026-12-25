package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.noteText
import java.io.File
import java.time.LocalDate

/** Port of the web app's ui/pickedHours.test.ts and of the hours in reportNote.test.ts. */
class PickedHoursTest {
    /** "=": written like this and read back, "<": only read, "x": the picker can't show it. */
    private val cases = File("../../../packages/shared/src/fixtures/picked-hours.tsv").readLines().filter { it.isNotEmpty() }.map { it.split("\t") }

    private fun minutes(time: String) = time.take(2).toInt() * 60 + time.takeLast(2).toInt()

    private fun weekOf(text: String): PickedWeek = text.split(" ").map { day ->
        when (day) {
            "?" -> null
            "off" -> emptyList()
            else -> day.split(",").map { span -> span.split("-").let { (a, b) -> HoursSpan(minutes(a), minutes(b)) } }
        }
    }

    @Test
    fun `writes a picked week and reads it back`() {
        val written = cases.filter { it[0] == "=" }
        assertEquals(written.map { it[1] }, written.map { writeHours(weekOf(it[2])) })
        for ((_, value, week) in cases.filter { it[0] != "x" }) assertEquals(value, weekOf(week), readHours(value))
        for ((_, value) in cases.filter { it[0] == "x" }) assertNull(value, readHours(value))
    }

    @Test
    fun `means the same to the reader of the place cards, where it takes the value`() {
        val monday = LocalDate.of(2027, 2, 1)
        var read = 0
        for ((_, value, text) in cases.filter { it[0] == "=" }) {
            val schedule = simpleSchedule(value) ?: continue
            val week = weekOf(text)
            for (d in 0..6) {
                val own = week[d].orEmpty().map { it.from until minOf(it.to, 1440) }
                val night = week[(d + 6) % 7].orEmpty().filter { it.to > 1440 }.map { 0 until it.to - 1440 }
                assertEquals("$value, day $d", night + own, schedule(monday.plusDays(d.toLong())).sortedBy { it.first })
            }
            read++
        }
        // (holidays and rules after a comma it leaves alone: the card shows the value as it is)
        assertTrue(read >= 11)
    }

    @Test
    fun `says nothing before something is picked, and what is missing after`() {
        val block = HoursBlock(1)
        fun at(from: Int, to: Int) = pickedHours(listOf(block.copy(days = listOf(0, 1), spans = listOf(PickedSpan(from, to)))))
        assertEquals(PickedHours(), pickedHours(listOf(block)))
        assertEquals(HoursProblem.INCOMPLETE, pickedHours(listOf(block.copy(days = listOf(0)))).problem)
        assertEquals(HoursProblem.INCOMPLETE, pickedHours(listOf(block.copy(spans = listOf(PickedSpan(480))))).problem)
        assertEquals(HoursProblem.INCOMPLETE, pickedHours(listOf(block.copy(kind = HoursKind.CLOSED))).problem)
        assertEquals(PickedHours("Mo-Tu 08:00-18:00", listOf(2, 3, 4, 5, 6)), at(480, 1080))
        assertEquals("Mo-Tu 18:00-24:00", at(1080, 0).value)
        assertEquals("Mo-Tu 18:00-02:00", at(1080, 120).value)
        assertEquals("Mo-Tu 00:00-24:00", at(0, 0).value)
        assertEquals(HoursProblem.OVERLAP, at(480, 480).problem)
        assertEquals("Mo-Tu 09:00-08:55", at(540, 535).value)
        // a break after midnight: the hours after it aren't the same day's morning
        val night = block.copy(days = listOf(4), spans = listOf(PickedSpan(1200, 30), PickedSpan(60, 240)))
        assertEquals(HoursProblem.OVERLAP, pickedHours(listOf(night)).problem)
    }

    @Test
    fun `starts from the hours the map has, and tells whether they changed`() {
        val before = "Fr-Sa 18:00-02:00; Mo-Th 18:00-01:00; Su off"
        val blocks = blocksOf(before)
        assertEquals(
            listOf(
                HoursBlock(1, listOf(0, 1, 2, 3), spans = listOf(PickedSpan(1080, 60))),
                HoursBlock(2, listOf(4, 5), spans = listOf(PickedSpan(1080, 120))),
                HoursBlock(3, listOf(6), HoursKind.CLOSED),
            ),
            blocks,
        )
        assertEquals("", pickedHours(blocks, before).value)
        assertEquals(PickedHours("Mo,Su off; Tu-Th 18:00-01:00, Fr-Sa 18:00-02:00"), pickedHours(withDays(blocks, 3, listOf(0, 6)), before))
        // too complicated to show: nothing of it is taken over
        assertEquals(listOf(HoursBlock(1)), blocksOf("Apr-Oct Mo-Fr 08:00-18:00"))
    }

    @Test
    fun `gives a day to one block at a time, and a break to its hours`() {
        val blocks = blocksOf("Mo-Fr 08:00-18:00; Sa 09:00-13:00")
        assertEquals(listOf(WEEKDAYS.take(6)), withDays(blocks, 1, WEEKDAYS.take(6)).map { it.days })
        // a new, still empty one stays
        assertEquals(listOf(listOf(0), listOf(5), emptyList()), withDays(withBlock(blocks), 1, listOf(0)).map { it.days })
        assertEquals(listOf(PickedSpan(480), PickedSpan(to = 1080)), withBreak(listOf(PickedSpan(480, 1080))))
        assertEquals(listOf(PickedSpan(480, 1080)), withoutBreak(listOf(PickedSpan(480, 720), PickedSpan(780, 1080)), 1))
    }

    @Test
    fun `gives the hours as a tag, with the old value to compare`() {
        val labels = HoursLabels("Opening hours", "Opening hours on the map so far", "Opening hours not known for", "Suggested tags")
        assertEquals(
            listOf(
                "Curry 36: They open on Saturdays now",
                "Opening hours on the map so far: Mo-Fr 08:00-17:00",
                "Opening hours not known for: Sun",
                "https://www.openstreetmap.org/node/30022140",
                "",
                "Suggested tags:",
                "opening_hours=Mo-Fr 08:00-18:00; Sa 09:00-13:00",
            ).joinToString("\n"),
            noteText(
                "Curry 36",
                hoursNoteText("They open on Saturdays now", NoteHours("Mo-Fr 08:00-18:00; Sa 09:00-13:00", "Mo-Fr 08:00-17:00", "Sun"), "node/30022140", labels),
            ),
        )
        assertEquals(
            "Curry 36: Opening hours\n\nSuggested tags:\nopening_hours=24/7\n(Overture Maps place, not in OSM: 08f1)",
            noteText("Curry 36", hoursNoteText(" ", NoteHours("24/7", ""), null, labels), "08f1"),
        )
        val seasons = "Apr-Oct Mo-Su 10:00-18:00"
        assertNull(noteHours(null, seasons) { "" })
        assertEquals(
            "Closed on Mondays in winter\nOpening hours on the map so far: $seasons",
            hoursNoteText("Closed on Mondays in winter", checkNotNull(noteHours(blocksOf(seasons), seasons) { "" }), null, labels),
        )
    }
}
