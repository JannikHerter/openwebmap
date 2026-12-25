package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Test

/** The web app's hiking/trails.app.test.ts: what a tap says. */
class TrailsTest {
    @Test
    fun `each once, with what OSM says of it and nothing of what it doesn't`() {
        assertEquals(
            listOf(
                Trail(grade = 1),
                Trail(grade = 3, faint = true, ropes = true, closed = true),
                Trail(grade = 6, ferrata = true, scale = "K5", name = "Seebener Klettersteig"),
                Trail(ferrata = true),
                TrailPlace("drinking_water", spring = true, seasonal = true),
                TrailPlace("shelter"),
            ),
            trailSpotsAt(
                listOf(
                    mapOf("grade" to "1", "route" to "2"),
                    // (MapLibre may give numbers as "1.0")
                    mapOf("grade" to "1.0"),
                    mapOf("grade" to "3", "faint" to "1", "ropes" to "1", "closed" to "1"),
                    mapOf("grade" to "6", "ferrata" to "1", "scale" to "K5", "name" to "Seebener Klettersteig"),
                    mapOf("ferrata" to "1"),
                    mapOf("kind" to "drinking_water", "spring" to "1", "seasonal" to "1"),
                    mapOf("kind" to "shelter"),
                    mapOf("kind" to "bivouac"),
                    // never a path nobody graded as an easy one
                    mapOf("route" to "1"),
                    mapOf("grade" to "9"),
                ),
            ),
        )
    }

    @Test
    fun `warns of exposed places from T3 on, on every via ferrata, and where there are ropes`() {
        assertEquals(listOf(false, false, true, true, true, true), (1..6).map { Trail(it).exposed })
        assertEquals(true, Trail(ferrata = true).exposed)
        assertEquals(true, Trail(grade = 2, ropes = true).exposed)
    }
}
