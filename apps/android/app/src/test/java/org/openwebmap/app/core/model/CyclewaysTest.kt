package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Test

/** The web app's cycling/cycleways.app.test.ts: what a tap says. */
class CyclewaysTest {
    @Test
    fun `each once, with what OSM says of it and nothing of what it doesn't`() {
        assertEquals(
            listOf(
                Cycleway(CyclewayKind.TRACK),
                Cycleway(CyclewayKind.LANE, own = true, against = true),
                Cycleway(CyclewayKind.ADVISORY, bothSides = true),
                Cycleway(CyclewayKind.STREET),
                Cycleway(CyclewayKind.SHARED, farm = true),
                Cycleway(CyclewayKind.NONE, signs = true),
            ),
            cyclewaysAt(
                listOf(
                    mapOf("kind" to "track", "route" to "3"),
                    mapOf("kind" to "track"),
                    mapOf("kind" to "lane", "own" to "1", "against" to "1.0"),
                    mapOf("kind" to "advisory", "both" to "1"),
                    mapOf("kind" to "street"),
                    mapOf("kind" to "shared", "farm" to "1"),
                    mapOf("kind" to "none", "signs" to "1"),
                    mapOf("kind" to "skyway"),
                ),
            ),
        )
    }
}
