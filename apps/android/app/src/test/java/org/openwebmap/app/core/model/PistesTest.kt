package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Test

/** The web app's ski/pistes.app.test.ts: what a tap says. */
class PistesTest {
    @Test
    fun `a piste once with its difficulty, a tour without, a lift with what it carries`() {
        val slope = mapOf("kind" to "downhill", "level" to "3", "ref" to "36", "name" to "Schlegelkopf")
        assertEquals(
            listOf(
                Piste(PisteKind.DOWNHILL, "36 Schlegelkopf", level = 3),
                // (blue on the sign, and very easy)
                Piste(PisteKind.DOWNHILL, null, level = 1),
                Piste(PisteKind.NORDIC, null, level = 0, style = NordicStyle.BOTH, lit = true),
                Piste(PisteKind.OFFPISTE, "Langer Zug"),
                Piste(PisteKind.SLED, null, ungroomed = true),
                Piste(PisteKind.CHAIR_LIFT, "Weibermahd", seats = 8, minutes = 5, winter = true),
            ),
            pistesAt(
                listOf(
                    slope,
                    slope + ("lit" to null),
                    mapOf("kind" to "downhill", "level" to "2.0", "novice" to "1"),
                    mapOf("kind" to "nordic", "style" to "both", "lit" to "1"),
                    mapOf("kind" to "offpiste", "level" to "4", "name" to "Langer Zug"),
                    mapOf("kind" to "sled", "ungroomed" to "1"),
                    mapOf("kind" to "chair_lift", "name" to "Weibermahd", "seats" to "8", "minutes" to "5.0", "winter" to "1"),
                    mapOf("kind" to "zipline"),
                ),
            ),
        )
    }

    @Test
    fun `lifts come with the hiking map too, tracks and lanes with the cycling map, and a downloaded region has nothing else of it`() {
        assertEquals(setOf("hiking", "lifts", "trails"), MapLayers(hiking = true).styleGroups)
        assertEquals(setOf("pistes", "lifts"), MapLayers(pistes = true).styleGroups)
        assertEquals(setOf("lifts", "cycleways", "trails"), MapLayers(hiking = true, cycling = true, terrain = true).offline().styleGroups)
        assertEquals(setOf("pistes", "lifts"), MapLayers(pistes = true, transit = true).offline().styleGroups)
        assertEquals(setOf("cycling", "cycleways"), MapLayers(cycling = true).styleGroups)
        assertEquals(setOf("cycleways"), MapLayers(cycling = true).offline().styleGroups)
    }
}
