package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import java.time.Instant

class KnownTrafficTest {
    private var now = 0L
    private val known = KnownTraffic { now }

    /** A report on a short line eastwards from `at`. */
    private fun event(
        id: String,
        kind: TrafficEventKind,
        at: LngLat = LngLat(9.80, 48.317),
        blocking: Boolean = false,
        penalized: Boolean = false,
        endsAtMs: Long? = null,
        advisory: Boolean = false,
        active: Boolean = true,
    ) = TrafficEvent(
        id = id,
        source = "bw-roadworks",
        kind = kind,
        title = id,
        blocking = blocking,
        penalized = penalized,
        advisory = advisory,
        active = active,
        endsAt = endsAtMs?.let { Instant.ofEpochMilli(it).toString() },
        geometry = EventGeometry.Line(List(5) { LngLat(at.lon + it * 0.001, at.lat) }),
    )

    @Test
    fun `a closure holds until its end, a jam's report for a quarter of an hour`() {
        known.remember(
            listOf(
                event("closed", TrafficEventKind.CLOSURE, blocking = true, endsAtMs = 60 * 60_000L),
                event("works", TrafficEventKind.ROADWORKS),
                event("jam", TrafficEventKind.JAM),
            ),
        )
        assertEquals(setOf("closed", "works", "jam"), known.usable().map { it.id }.toSet())
        now = LIVE_REPORT_KEEP_MS
        assertTrue(known.holds("jam"))
        now = LIVE_REPORT_KEEP_MS + 1
        assertFalse(known.holds("jam"))
        assertEquals(setOf("closed", "works"), known.usable().map { it.id }.toSet())
        now = 60 * 60_000L
        assertEquals(listOf("works"), known.usable().map { it.id })
        // planned, but heard of a day ago: what of it still holds is no longer known
        now = PLANNED_KEEP_MS + 1
        assertEquals(emptyList<String>(), known.usable().map { it.id })
        assertFalse(known.holds("unheard"))
    }

    @Test
    fun `the closures to avoid are those the router applies`() {
        known.remember(
            listOf(
                event("blocked", TrafficEventKind.CLOSURE, blocking = true),
                event("long", TrafficEventKind.CLOSURE, penalized = true),
                event("advice", TrafficEventKind.CLOSURE, blocking = true, advisory = true),
                event("later", TrafficEventKind.CLOSURE, active = false),
                event("works", TrafficEventKind.ROADWORKS),
                event("jam", TrafficEventKind.JAM),
            ),
        )
        assertEquals(setOf("blocked", "long"), known.closures().map { it.id }.toSet())
    }

    @Test
    fun `a lookup of the closures around a route forgets the lifted ones there, not elsewhere`() {
        val ehingen = LngLat(9.72, 48.28)
        val far = LngLat(13.4, 52.52)
        known.remember(
            listOf(
                event("lifted", TrafficEventKind.CLOSURE, at = LngLat(9.75, 48.29), blocking = true),
                event("elsewhere", TrafficEventKind.CLOSURE, at = far, blocking = true),
                event("jam", TrafficEventKind.JAM, at = LngLat(9.75, 48.29)),
            ),
        )
        val route = LineIndex(listOf(ehingen, LngLat(9.80, 48.30)))
        val fresh = event("new", TrafficEventKind.CLOSURE, at = LngLat(9.79, 48.31), blocking = true)
        known.rememberClosuresAround(route, 5_000.0, listOf(fresh))
        assertEquals(setOf("elsewhere", "new"), known.closures().map { it.id }.toSet())
        // a jam is no closure: not the lookup's to forget
        assertTrue(known.holds("jam"))
    }

    @Test
    fun `the phone avoids the nearest closures, in both directions`() {
        val here = LngLat(9.72, 48.28)
        val closures = listOf(
            event("far", TrafficEventKind.CLOSURE, at = LngLat(10.5, 48.5), blocking = true),
            event("near", TrafficEventKind.CLOSURE, at = LngLat(9.73, 48.28), blocking = true),
        )
        val spots = phoneExclusions(closures, here, max = 1).single()
        // three spots along the one closure nearest
        assertEquals(3, spots.size)
        assertTrue(spots.all { it.lon in 9.73..9.735 })
        assertTrue(spots.all { it.heading == null && it.headingTolerance == null })
        assertNull(phoneExclusions(emptyList(), here).firstOrNull())
    }
}
