package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Test

/** The routes listed for a tap on the hiking and cycling layers (web: map/RoutePopups.tsx). */
class WaymarkedRoutesTest {
    @Test
    fun `lists each route once, by name or ref, with its kind and network`() {
        val routes = waymarkedRoutes(
            listOf(
                mapOf("name" to "Rheinsteig", "route" to "hiking", "network" to "rwn"),
                mapOf("name" to "Rheinsteig", "route" to "hiking", "network" to "rwn"),
                mapOf("ref" to "EV15", "route" to "bicycle", "network" to "icn"),
                mapOf("name" to "Trail", "route" to "mtb"),
                mapOf("route" to "hiking"),
            ),
        )
        assertEquals(
            listOf(
                WaymarkedRoute("Rheinsteig", cycling = false, RouteNetwork.REGIONAL),
                WaymarkedRoute("EV15", cycling = true, RouteNetwork.INTERNATIONAL),
                WaymarkedRoute("Trail", cycling = true, null),
            ),
            routes,
        )
    }

    @Test
    fun `lists at most five`() {
        val many = List(8) { mapOf("name" to "Route $it", "route" to "hiking", "network" to "lwn") }
        assertEquals(List(5) { "Route $it" }, waymarkedRoutes(many).map { it.name })
        assertEquals(RouteNetwork.LOCAL, waymarkedRoutes(many).first().network)
        assertEquals(RouteNetwork.NATIONAL, routeNetwork("ncn"))
        assertEquals(null, routeNetwork("proposed"))
    }
}
