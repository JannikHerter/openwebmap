package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

/** Ports apps/web/src/nav/progress.test.ts. */
class ProgressTest {
    private fun trip(vararg names: String) = names.map { Place(id = it, name = it, lngLat = LngLat(13.0, 52.0)) }

    @Test
    fun `leaves out the stops already reached and keeps the destination`() {
        val here = trip("here").single()
        assertEquals(trip("here", "B", "C", "D"), tripFrom(here, trip("A", "B", "C", "D"), 0))
        assertEquals(trip("here", "C", "D"), tripFrom(here, trip("A", "B", "C", "D"), 1))
        assertEquals(trip("here", "D"), tripFrom(here, trip("A", "D"), 0))
    }
}
