package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.R
import org.openwebmap.app.core.api.CHARGING_SOURCE_IDS
import org.openwebmap.app.core.api.WARNING_SOURCES

/**
 * The service sends only the publishers the app names (`sources=`): each of them needs its
 * credit line here, or a card says "Source: bfe" (web: typed as a Record of all sources).
 */
class SourceCreditsTest {
    @Test
    fun `every charging publisher the app asks for has its credit`() {
        assertEquals(CHARGING_SOURCE_IDS.toSet(), CHARGING_SOURCES.keys)
    }

    @Test
    fun `every warning publisher the app asks for has its credit`() {
        for (source in WARNING_SOURCES) assertNotNull(source, warningSourceRes(source))
    }

    @Test
    fun `only German air is credited to the Umweltbundesamt`() {
        assertEquals(R.string.airAttribution, airSourceRes("Umweltbundesamt"))
        assertEquals(R.string.airAttributionBe, airSourceRes("IRCEL-CELINE"))
        assertNull(airSourceRes("© Crown 2026 copyright Defra via uk-air.defra.gov.uk"))
    }
}
