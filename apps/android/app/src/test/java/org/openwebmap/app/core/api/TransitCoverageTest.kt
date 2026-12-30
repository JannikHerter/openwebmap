package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/** Port of apps/web/src/transit/coverage.test.ts. */
class TransitCoverageTest {
    @Test
    fun `knows Belgian cities and their neighbours`() {
        val belgian = listOf(LngLat(4.3517, 50.8503), LngLat(4.4025, 51.2194), LngLat(5.5797, 50.6326), LngLat(2.9186, 51.2154), LngLat(5.8167, 49.6833))
        for (p in belgian) assertEquals("$p", null, partialTransitCoverage(listOf(p)))
        // Aachen, Maastricht, Luxembourg, Breda, Zürich, Vaduz, Lindau, Freilassing
        val others = listOf(
            LngLat(6.0839, 50.7753), LngLat(5.6913, 50.8514), LngLat(6.1296, 49.6116), LngLat(4.7762, 51.5719),
            LngLat(8.5417, 47.3769), LngLat(9.5215, 47.141), LngLat(9.6842, 47.5459), LngLat(12.9, 47.72),
        )
        for (p in belgian + others) assertEquals("$p", null, outsideTransitCoverage(listOf(p)))
        assertEquals("tr", outsideTransitCoverage(listOf(LngLat(32.8597, 39.9334)))) // Ankara: no feed with a usable licence
        assertEquals(null, outsideTransitCoverage(listOf(LngLat(4.0, 56.0)))) // the North Sea
    }

    @Test
    fun `knows Austrian cities`() {
        // Wien, Salzburg, Innsbruck, Bregenz, Graz
        val austrian = listOf(LngLat(16.3725, 48.2083), LngLat(13.055, 47.8095), LngLat(11.3933, 47.2692), LngLat(9.7471, 47.5031), LngLat(15.4395, 47.0707))
        for (p in austrian) {
            assertEquals("$p", "at", partialTransitCoverage(listOf(p))?.first) // ÖBB and Wiener Linien
            assertEquals("$p", null, outsideTransitCoverage(listOf(p)))
        }
        // a trip from München to Salzburg: the Austrian end counts
        assertEquals("at", partialTransitCoverage(listOf(LngLat(11.5583, 48.1402), austrian[1]))?.first)
    }

    @Test
    fun knowsWhereOnlySomeTimetablesAreThere() {
        val prague = LngLat(14.4353, 50.083)
        val dresden = LngLat(13.732, 51.0405)
        assertEquals(null, outsideTransitCoverage(listOf(prague)))
        assertEquals("cz", partialTransitCoverage(listOf(dresden, prague))?.first)
        assertEquals(null, partialTransitCoverage(listOf(dresden)))
        val paris = LngLat(2.3522, 48.8566)
        assertEquals(null, outsideTransitCoverage(listOf(paris)))
        assertEquals("fr", partialTransitCoverage(listOf(paris))?.first)
        assertEquals("sk" to TransitGap.NO_CITIES, partialTransitCoverage(listOf(LngLat(21.2611, 48.7164)))) // Košice
        val cluj = LngLat(23.5899, 46.7712)
        assertEquals(null, outsideTransitCoverage(listOf(cluj)))
        assertEquals("ro" to TransitGap.NO_CITIES, partialTransitCoverage(listOf(cluj))) // all trains, no city's buses
        assertEquals("si", partialTransitCoverage(listOf(LngLat(14.5058, 46.0569)))?.first) // Ljubljana: not its own buses
        val reykjavik = LngLat(-21.9426, 64.1466)
        assertEquals(null, outsideTransitCoverage(listOf(reykjavik)))
        assertEquals("is", partialTransitCoverage(listOf(reykjavik))?.first) // Strætó's buses only
        assertEquals("hr" to TransitGap.NO_CITIES, partialTransitCoverage(listOf(LngLat(15.98, 45.81))))
        val sofia = LngLat(23.3219, 42.6977)
        assertEquals(null, outsideTransitCoverage(listOf(sofia)))
        assertEquals("bg" to TransitGap.NO_TRAINS, partialTransitCoverage(listOf(sofia)))
        val budapest = LngLat(19.0402, 47.4979)
        assertEquals(null, outsideTransitCoverage(listOf(budapest)))
        assertEquals("hu" to TransitGap.NO_TRAINS, partialTransitCoverage(listOf(budapest)))
        assertEquals("gr", outsideTransitCoverage(listOf(LngLat(22.9446, 40.6401)))) // Thessaloniki: its file is off
        // Helsinki, Oslo, Stockholm, Dublin, Copenhagen, Vilnius, Tallinn, Nicosia (Cyprus has no trains), Monaco: the whole country
        val whole = listOf(
            LngLat(24.9414, 60.1713), LngLat(10.7523, 59.9109), LngLat(18.0581, 59.3301), LngLat(-6.2471, 53.3532),
            LngLat(12.5683, 55.6761), LngLat(25.2797, 54.6872), LngLat(24.7454, 59.4372),
            LngLat(33.3823, 35.1656), LngLat(7.4197, 43.7389),
        )
        assertEquals(null, outsideTransitCoverage(whole))
        assertEquals(null, partialTransitCoverage(whole))
    }
    @Test
    fun saysWhatIsMissingAndPutsMissingTrainsFirst() {
        val madrid = LngLat(-3.7038, 40.4168)
        val lisbon = LngLat(-9.1393, 38.7223)
        val milan = LngLat(9.19, 45.4642)
        val krakow = LngLat(19.945, 50.0647)
        val paris = LngLat(2.3522, 48.8566)
        assertEquals(null, outsideTransitCoverage(listOf(madrid, lisbon, milan, krakow)))
        assertEquals("es" to TransitGap.NO_CITIES, partialTransitCoverage(listOf(madrid)))
        assertEquals("pl" to TransitGap.NO_TRAINS_OR_WARSAW_METRO, partialTransitCoverage(listOf(krakow)))
        assertEquals("it" to TransitGap.NO_TRAINS_OR_METROS, partialTransitCoverage(listOf(paris, milan)))
        assertEquals("pt" to TransitGap.NO_TRAINS_OR_METROS, partialTransitCoverage(listOf(madrid, lisbon)))
        assertEquals("fr" to TransitGap.SOME, partialTransitCoverage(listOf(paris, madrid)))
    }
    @Test
    fun saysForTheUnitedKingdomThatItsTrainsAreMissing() {
        val belfast = LngLat(-5.9301, 54.5973)
        val cities = listOf(LngLat(-0.1276, 51.5072), LngLat(-3.1883, 55.9533), LngLat(-3.1791, 51.4816), belfast)
        val gap = "gb" to TransitGap.NO_TRAINS_OR_NORTHERN_IRELAND
        for (p in cities) {
            assertEquals(null, outsideTransitCoverage(listOf(p)))
            assertEquals(gap, partialTransitCoverage(listOf(p)))
        }
        assertEquals(gap, partialTransitCoverage(listOf(LngLat(-6.2471, 53.3532), belfast)))
        assertEquals(gap, partialTransitCoverage(listOf(LngLat(2.3522, 48.8566), cities[0])))
    }
}
