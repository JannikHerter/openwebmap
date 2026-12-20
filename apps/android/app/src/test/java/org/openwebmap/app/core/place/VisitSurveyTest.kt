package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

class VisitSurveyTest {
    @Test
    fun `only the two surveyed zoos get their average, regardless of the displayed name`() {
        val zoo = Place("way/9393789", "Berlin Zoo", LngLat(13.33923, 52.50845), category = "tourism=zoo", tags = mapOf("wikidata" to "Q154828"))
        val survey = visitSurvey(zoo)!!
        assertEquals(220, survey.averageMinutes)
        assertEquals(2024, survey.year)
        assertEquals("Zoo Berlin", survey.source.name)
        assertEquals("Tierpark Berlin", visitSurvey(zoo.copy(tags = mapOf("wikidata" to "Q702771")))?.source?.name)
        assertNull(visitSurvey(zoo.copy(tags = mapOf("duration" to "02:00"))))
        assertNull(visitSurvey(zoo.copy(category = "railway=station")))
    }
}
