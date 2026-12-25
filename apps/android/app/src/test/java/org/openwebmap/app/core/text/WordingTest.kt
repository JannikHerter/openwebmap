package org.openwebmap.app.core.text

import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.core.api.parseEvent
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import org.openwebmap.app.testing.EnglishStrings
import org.openwebmap.app.testing.GermanStrings
import org.openwebmap.app.testing.fixture
import java.util.Locale

/** Ports apps/web/src/nav/wording.test.ts, lib/format.test.ts and traffic/labels.test.ts. */
class WordingTest {
    private val english = EnglishStrings()
    private val german = GermanStrings()
    private val systemLocale = Locale.getDefault()

    /** The texts must not depend on the phone's language, only on the one they are given. */
    @Before
    fun anotherSystemLanguage() = Locale.setDefault(Locale.forLanguageTag("tr-TR"))

    @After
    fun restore() = Locale.setDefault(systemLocale)

    @Test
    fun `the ruler measures to the metre or foot`() {
        val km = DistanceUnits.KILOMETRES
        assertEquals("250 m", formatMeasuredDistance(249.6, Locale.ENGLISH, km))
        assertEquals("1.000 km", formatMeasuredDistance(999.6, Locale.ENGLISH, km))
        assertEquals("1.001 km", formatMeasuredDistance(1000.5, Locale.ENGLISH, km))
        assertEquals("12,346 km", formatMeasuredDistance(12_345.6, Locale.GERMANY, km))
        assertEquals("1312 ft", formatMeasuredDistance(400.0, Locale.ENGLISH, DistanceUnits.MILES))
        assertEquals("0.250 mi", formatMeasuredDistance(402.336, Locale.ENGLISH, DistanceUnits.MILES))
    }

    @Test
    fun `land is measured in the units people use for it`() {
        fun metric(m2: Double) = formatArea(m2, Locale.ENGLISH, DistanceUnits.KILOMETRES)
        assertEquals("812 m²", metric(812.4))
        assertEquals("9999 m²", metric(9999.0))
        assertEquals("3.25 ha", metric(32_541.0))
        assertEquals("99.9 ha", metric(999_000.0))
        assertEquals("1.5 km²", metric(1_500_000.0))
        assertEquals("357,022 km²", metric(357_022e6))
        assertEquals("3,25 ha", formatArea(32_541.0, Locale.GERMANY, DistanceUnits.KILOMETRES))
        fun imperial(m2: Double) = formatArea(m2, Locale.ENGLISH, DistanceUnits.MILES)
        assertEquals("1076 ft²", imperial(100.0))
        assertEquals("1 ac", imperial(4046.9))
        assertEquals("8.04 ac", imperial(32_541.0))
        assertEquals("1 mi²", imperial(2.6e6))
        assertEquals("103,701 mi²", imperial(268_584e6))
    }

    @Test
    fun `miles use local decimals and feet near the turn`() {
        val units = DistanceUnits.MILES
        assertEquals("108 mi", formatDistance(173_100.0, Locale.ENGLISH, units))
        assertEquals("173 km", formatDistance(173_100.0, Locale.US))
        assertEquals("1,5 mi", formatDistance(2414.016, Locale.GERMANY, units))
        assertEquals("0 ft", formatDistance(0.0, Locale.US, units))
        assertEquals("1300 ft", formatDistance(400.0, Locale.US, units))
        assertEquals("0.3 mi", formatDistance(402.336, Locale.US, units))
        val miles = EnglishStrings(units)
        assertEquals("In 800 feet, turn right.", withDistance("Turn right.", 245.0, miles))
        assertEquals("In 0.5 miles, turn left.", withDistance("Turn left.", 805.0, miles))
        val joined = "Turn right. Then, in 30 meters, turn left."
        assertEquals("Turn right. Then, in 100 feet, turn left.", spokenInstruction(joined, miles))
        assertEquals("Then, in less than 30 feet, turn left.", spokenInstruction("Then, in less than 10 meters, turn left.", miles))
        assertEquals(joined, spokenInstruction(joined, english))
        // the same joint in Valhalla's Spanish, Italian and Polish
        assertEquals("Después, en 100 feet, Gire.", spokenInstruction("Después, en 30 metros, Gire.", miles))
        assertEquals("poi, tra 100 feet , Svolta.", spokenInstruction("poi, tra 30 metri , Svolta.", miles))
        assertEquals("Następnie za 100 feet: Skręć.", spokenInstruction("Następnie za 30 m: Skręć.", miles))
        assertEquals("za mniej niż 30 feet: Skręć.", spokenInstruction("za mniej niż 10 metrów: Skręć.", miles))
        // … Portuguese, Czech, Danish and Swedish
        assertEquals("Depois, em 100 feet, Vire.", spokenInstruction("Depois, em 30 metros, Vire.", miles))
        assertEquals("Poté za 100 feet, Odbočte.", spokenInstruction("Poté za 30 metrů, Odbočte.", miles))
        assertEquals("Derefter, om 100 feet, Drej.", spokenInstruction("Derefter, om 30 meter, Drej.", miles))
        assertEquals("Därefter, i mindre än 30 feet, Sväng.", spokenInstruction("Därefter, i mindre än 10 meter, Sväng.", miles))
    }

    // ---- street names in one language ----

    @Test
    fun `keeps the part of a Brussels street name in the UI language`() {
        assertEquals("Wetstraat", oneLanguage("Rue de la Loi - Wetstraat", "nl"))
        assertEquals("Rue de la Loi", oneLanguage("Rue de la Loi - Wetstraat", "fr"))
        assertEquals("Boulevard Anspach", oneLanguage("Boulevard Anspach - Anspachlaan", "en"))
        assertEquals("Nieuwstraat", oneLanguage("Nieuwstraat - Rue Neuve", "nl"))
        assertEquals("Rue Neuve", oneLanguage("Nieuwstraat - Rue Neuve", "fr"))
        // any other language: the part that comes first
        assertEquals("Nieuwstraat", oneLanguage("Nieuwstraat - Rue Neuve", "de"))
    }

    @Test
    fun `leaves other names with a dash alone`() {
        assertEquals("Konrad-Adenauer-Ufer", oneLanguage("Konrad-Adenauer-Ufer", "de"))
        assertEquals("A3 - Köln", oneLanguage("A3 - Köln", "de"))
        // two Dutch names, three parts
        assertEquals("Kerkstraat - Dorpsstraat", oneLanguage("Kerkstraat - Dorpsstraat", "nl"))
        assertEquals("Rue A - Bstraat - C", oneLanguage("Rue A - Bstraat - C", "nl"))
    }

    @Test
    fun `rewrites the street names of an instruction`() {
        assertEquals(
            "Sla rechtsaf naar Wetstraat.",
            withOneLanguage("Sla rechtsaf naar Rue de la Loi - Wetstraat.", listOf("Rue de la Loi - Wetstraat"), "nl"),
        )
        // every street of the maneuver, wherever it is named
        assertEquals(
            "Tournez à droite sur Rue de la Loi. Restez sur Rue de la Loi, puis Boulevard Anspach.",
            withOneLanguage(
                "Tournez à droite sur Rue de la Loi - Wetstraat. Restez sur Rue de la Loi - Wetstraat, puis Boulevard Anspach - Anspachlaan.",
                listOf("Rue de la Loi - Wetstraat", "Boulevard Anspach - Anspachlaan"),
                "fr",
            ),
        )
        assertEquals("Turn left onto Heumarkt.", withOneLanguage("Turn left onto Heumarkt.", listOf("Heumarkt"), "en"))
    }

    // ---- the early prompt ----

    @Test
    fun `puts the rounded distance in front of the instruction`() {
        assertEquals("In 400 metres, turn right onto Heumarkt.", withDistance("Turn right onto Heumarkt.", 412.0, english))
        assertEquals("In 250 metres, turn left.", withDistance("Turn left.", 238.0, english))
    }

    @Test
    fun `rounds to 50 m, and to 100 m from 500 m on`() {
        assertEquals("In 150 metres, turn left.", withDistance("Turn left.", 151.0, english))
        assertEquals("In 500 metres, turn left.", withDistance("Turn left.", 475.0, english))
        assertEquals("In 500 metres, turn left.", withDistance("Turn left.", 540.0, english))
        assertEquals("In 600 metres, turn left.", withDistance("Turn left.", 560.0, english))
        assertEquals("In 1200 metres, turn left.", withDistance("Turn left.", 1249.0, english))
    }

    @Test
    fun `goes on in lower case in English only`() {
        assertEquals("In 400 Metern: Rechts abbiegen auf Heumarkt.", withDistance("Rechts abbiegen auf Heumarkt.", 412.0, german))
        // in a Turkish system "I" would become a dotless "ı"
        assertEquals("In 300 metres, in the roundabout take the 2nd exit.", withDistance("In the roundabout take the 2nd exit.", 300.0, english))
    }

    @Test
    fun `writes the verb after Then in lower case, in English`() {
        assertEquals("Bear right. Then turn right.", tidyInstruction("Bear right. Then Turn right.", "en"))
        assertEquals("Turn left onto Heumarkt.", tidyInstruction("Turn left onto Heumarkt.", "en"))
        assertEquals("Turn right. Then you will arrive at your destination.", tidyInstruction("Turn right. Then You will arrive at your destination.", "en"))
        // a road number is no verb
        assertEquals("Keep left. Then A 57.", tidyInstruction("Keep left. Then A 57.", "en"))
        assertEquals("Rechts halten. Then Turn.", tidyInstruction("Rechts halten. Then Turn.", "de"))
    }

    // ---- distances and durations ----

    @Test
    fun `rounds metres and switches to km before showing 1000 m`() {
        assertEquals("60 m", formatDistance(64.0, Locale.ENGLISH))
        assertEquals("950 m", formatDistance(940.0, Locale.ENGLISH))
        assertEquals("1 km", formatDistance(980.0, Locale.ENGLISH))
        assertEquals("12 km", formatDistance(12_400.0, Locale.ENGLISH))
    }

    @Test
    fun `rounds to 10 m below 100 m and to 50 m above`() {
        assertEquals("0 m", formatDistance(4.0, Locale.ENGLISH))
        assertEquals("10 m", formatDistance(5.0, Locale.ENGLISH))
        assertEquals("100 m", formatDistance(95.0, Locale.ENGLISH))
        assertEquals("100 m", formatDistance(120.0, Locale.ENGLISH))
        assertEquals("150 m", formatDistance(125.0, Locale.ENGLISH))
        assertEquals("950 m", formatDistance(974.0, Locale.ENGLISH))
        assertEquals("1 km", formatDistance(975.0, Locale.ENGLISH))
    }

    @Test
    fun `gives kilometres with one decimal below 10 km, rounded like the web app`() {
        assertEquals("1.5 km", formatDistance(1_500.0, Locale.ENGLISH))
        assertEquals("3.5 km", formatDistance(3_460.0, Locale.ENGLISH))
        // halves go up (Intl.NumberFormat), not to the even digit
        assertEquals("1.3 km", formatDistance(1_250.0, Locale.ENGLISH))
        assertEquals("1.7 km", formatDistance(1_650.0, Locale.ENGLISH))
        assertEquals("2.5 km", formatDistance(2_450.0, Locale.ENGLISH))
        assertEquals("10 km", formatDistance(9_950.0, Locale.ENGLISH))
        assertEquals("9.9 km", formatDistance(9_949.0, Locale.ENGLISH))
        assertEquals("2 km", formatDistance(2_000.0, Locale.ENGLISH))
        assertEquals("11 km", formatDistance(10_500.0, Locale.ENGLISH))
        assertEquals("346 km", formatDistance(346_200.0, Locale.ENGLISH))
    }

    @Test
    fun `writes the decimal as the language does`() {
        assertEquals("1,3 km", formatDistance(1_250.0, Locale.GERMANY))
        assertEquals("1,5 km", formatDistance(1_500.0, Locale.forLanguageTag("nl-NL")))
        assertEquals("1,5 km", formatDistance(1_500.0, Locale.forLanguageTag("fr-FR")))
        assertEquals("1.5 km", formatDistance(1_500.0, Locale.forLanguageTag("en-US")))
        // Switch back on the same thread, then reuse the formatter for a rounded half.
        assertEquals("2 km", formatDistance(2_000.0, Locale.GERMANY))
        assertEquals("1,7 km", formatDistance(1_650.0, Locale.GERMANY))
    }

    @Test
    fun `gives minutes, and hours with the minutes left over`() {
        assertEquals("1 min", formatDuration(20.0, english))
        assertEquals("1 min", formatDuration(89.0, english))
        assertEquals("2 min", formatDuration(90.0, english))
        assertEquals("23 min", formatDuration(23 * 60.0, english))
        assertEquals("59 min", formatDuration(59 * 60.0 + 29, english))
        assertEquals("1 h", formatDuration(59 * 60.0 + 30, english))
        assertEquals("2 h 23 min", formatDuration(143 * 60.0, english))
        assertEquals("2 Std. 23 Min.", formatDuration(143 * 60.0, german))
        assertEquals("23 Min.", formatDuration(23 * 60.0, german))
        assertEquals("3 Std.", formatDuration(3 * 3600.0, german))
    }

    // ---- titles of traffic reports ----

    private fun report(
        title: String,
        source: String = "",
        road: String? = null,
        measure: String? = null,
        rampOnly: Boolean = false,
        description: List<String> = emptyList(),
    ) = TrafficEvent(
        id = "x",
        source = source,
        kind = TrafficEventKind.CLOSURE,
        title = title,
        description = description,
        road = road,
        measure = measure,
        rampOnly = rampOnly,
        geometry = EventGeometry.Point(LngLat(5.0, 52.0)),
    )

    @Test
    fun `builds titles of code-only feeds in the UI language`() {
        assertEquals(
            "Road closed – Gemeente Utrecht",
            eventTitle(report("Road closed – Gemeente Utrecht", "ndw-closures", measure = "roadClosed", description = listOf("Gemeente Utrecht")), english),
        )
        // CITA: the road first, then the measure (the feed's own title is French)
        assertEquals(
            "A6 – Maintenance works",
            eventTitle(report("A6 – Travaux d'entretien", "cita", road = "A6", measure = "MaintenanceWorks", description = listOf("Voie de droite fermée")), english),
        )
        // GIPOD names the road authority too
        assertEquals(
            "Road closed – Stad Gent",
            eventTitle(report("Wegenwerken", "gipod", measure = "roadClosed", description = listOf("Stad Gent", "Riolering")), english),
        )
        assertEquals(
            "A13 – Lanes closed (ramp)",
            eventTitle(report("x", "ndw-closures", road = "A13", measure = "laneClosures", rampOnly = true), english),
        )
    }

    @Test
    fun `keeps the feed's title when there is no code, or one we have no words for`() {
        assertEquals("A1 | Köln-Nord - Leverkusen", eventTitle(report("A1 | Köln-Nord - Leverkusen"), english))
        assertEquals("Some title", eventTitle(report("Some title", "ndw-closures", measure = "somethingNew"), english))
    }

    @Test
    fun `leaves out a road or an authority that is empty`() {
        assertEquals("Road closed", eventTitle(report("x", "ndw-closures", road = "", measure = "roadClosed", description = listOf("")), english))
    }

    @Test
    fun `titles the recorded closure in Utrecht from its code`() {
        val closure = parseEvent(Json.parseToJsonElement(fixture("traffic/event-ndw-closure.json")))!!
        assertEquals("Carriageway closed – Gemeente Utrecht", eventTitle(closure, english))
    }

    @Test
    fun `causes in words, a code without words of ours readable, as the web app does`() {
        assertEquals(EventCause.CONSTRUCTION, eventCause("roadworks"))
        assertEquals(EventCause.CONSTRUCTION, eventCause("constructionWork"))
        assertEquals(EventCause.WEATHER, eventCause("poorEnvironmentConditions"))
        assertNull(eventCause("roadSurfaceDamage"))
        // (not in Turkish casing, whatever the phone's language)
        assertEquals("Road surface damage", humanizeCode("roadSurfaceDamage"))
        assertEquals("Ice", humanizeCode("ice"))
    }
}
