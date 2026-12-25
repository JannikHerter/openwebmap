package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pins the port to the web app's ui/missingPlace.ts (and its missingPlace.test.ts). */
class MissingPlaceTest {
    private val labels = MissingNoteLabels("Missing place", "Kind", "Opening hours", "Opening hours not known for", "Suggested tags")
    private fun kind(id: String) = MISSING_KINDS.first { it.id == id }

    @Test
    fun `says what the user told and suggests the tags`() {
        val place = MissingPlace(
            name = " Physio  Müller ",
            kind = kind("physiotherapist"),
            hours = "Mo–Fr 8–18 Uhr",
            website = "physio-mueller.de",
            phone = "+49 221 123456",
            note = "2nd floor, entrance in the courtyard",
        )
        assertEquals(
            listOf(
                "Missing place: Physio Müller",
                "Kind: Physiotherapist",
                "Opening hours: Mo–Fr 8–18 Uhr",
                "2nd floor, entrance in the courtyard",
                "",
                "Suggested tags:",
                "name=Physio Müller",
                "healthcare=physiotherapist",
                "website=https://physio-mueller.de/",
                "phone=+49 221 123456",
            ).joinToString("\n"),
            missingPlaceNoteText(place, kind("physiotherapist"), labels, "en"),
        )
    }

    @Test
    fun `leaves out what wasn't given, and a kind without tags`() {
        assertEquals(
            "Missing place: Repair café\nRepair café\n\nSuggested tags:\nname=Repair café",
            missingPlaceNoteText(MissingPlace("Repair café", kind("other"), note = "Repair café"), kind("other"), labels, "en"),
        )
        assertEquals(
            "Missing place: Dr. Kaya\nKind: Arztpraxis\n\nSuggested tags:\nname=Dr. Kaya\namenity=doctors\nhealthcare=doctor",
            missingPlaceNoteText(MissingPlace("Dr. Kaya", kind("doctor")), kind("doctor"), labels, "de"),
        )
    }

    @Test
    fun `suggests picked hours as a tag, beside what was typed about them`() {
        val place = MissingPlace("Bäcker Peter", kind("bakery"), hours = "closed in August", picked = NoteHours("Mo-Fr 08:00-18:00", unknown = "Sat, Sun"))
        assertEquals(
            listOf(
                "Missing place: Bäcker Peter",
                "Kind: Bakery",
                "Opening hours: closed in August",
                "Opening hours not known for: Sat, Sun",
                "",
                "Suggested tags:",
                "name=Bäcker Peter",
                "shop=bakery",
                "opening_hours=Mo-Fr 08:00-18:00",
            ).joinToString("\n"),
            missingPlaceNoteText(place, kind("bakery"), labels, "en"),
        )
    }

    @Test
    fun `keeps a typed line break out of the tags`() {
        val text = missingPlaceNoteText(MissingPlace("A\nshop=no", kind("bakery")), kind("bakery"), labels, "en")
        assertTrue(text.contains("name=A shop=no\nshop=bakery"))
    }

    @Test
    fun `fits the service's 1000 characters with every field full`() {
        val place = MissingPlace(
            name = "N".repeat(MissingMax.NAME),
            kind = kind("physiotherapist"),
            hours = "H".repeat(MissingMax.HOURS),
            website = "example.com/" + "w".repeat(MissingMax.WEBSITE - 21),
            phone = "1".repeat(MissingMax.PHONE),
            note = "x".repeat(MissingMax.NOTE),
        )
        val text = missingPlaceNoteText(place, kind("physiotherapist"), labels, "en")
        assertTrue(text.contains("website=https://example.com/"))
        assertTrue(text.length <= 1000)
    }

    @Test
    fun `names what is missing or wrong`() {
        assertEquals(MissingProblem.NAME, missingPlaceProblem(MissingPlace("", null)))
        assertEquals(MissingProblem.KIND, missingPlaceProblem(MissingPlace("Bäcker Peter", null)))
        assertNull(missingPlaceProblem(MissingPlace("Bäcker Peter", kind("bakery"))))
        assertEquals(MissingProblem.NOTE, missingPlaceProblem(MissingPlace("Something", kind("other"))))
        assertEquals(MissingProblem.WEBSITE, missingPlaceProblem(MissingPlace("Bäcker Peter", kind("bakery"), website = "nope")))
        assertEquals(MissingProblem.PHONE, missingPlaceProblem(MissingPlace("Bäcker Peter", kind("bakery"), phone = "call")))
    }

    @Test
    fun `takes phone numbers and web addresses as typed`() {
        assertEquals("0221 / 12 34-56", parsePhone(" 0221 / 12 34-56 "))
        assertEquals("+49 (221) 123456", parsePhone("+49 (221) 123456"))
        assertNull(parsePhone("1234"))
        assertNull(parsePhone("call me"))
        assertEquals("https://www.example.com/", parseWebsite("www.example.com"))
        assertNull(parseWebsite("example"))
        assertNull(parseWebsite("example.com/" + "a".repeat(200)))
        // an e-mail address or a login is no website, and never goes into a public note
        assertNull(parseWebsite("jane@example.com"))
        assertNull(parseWebsite("https://jane:secret@example.com/"))
        assertEquals("https://example.com/@team", parseWebsite("example.com/@team"))
    }

    @Test
    fun `has unique ids and ends with a kind without tags`() {
        assertEquals(MISSING_KINDS.size, MISSING_KINDS.map { it.id }.toSet().size)
        assertEquals(emptyList<Pair<String, String>>(), MISSING_KINDS.last().tags)
        // as many as the web app's picker, each in every language of the app
        assertEquals(26, MISSING_KINDS.size)
        assertTrue(MISSING_KINDS.all { it.label.keys == setOf("en", "de", "nl", "fr") })
    }
}
