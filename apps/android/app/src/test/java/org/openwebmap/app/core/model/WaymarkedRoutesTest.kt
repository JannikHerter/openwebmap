package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Test

/** The routes listed for a tap on the hiking, cycling and transit layers (web: map/RoutePopups.tsx). */
class WaymarkedRoutesTest {
    @Test
    fun `lists each route once, by name or ref, with its kind and network`() {
        val routes = waymarkedRoutes(
            listOf(
                mapOf("name" to "Rheinsteig", "route" to "hiking", "network" to "rwn", "id" to "123"),
                mapOf("name" to "Rheinsteig", "route" to "hiking", "network" to "rwn", "id" to "123"),
                mapOf("ref" to "EV15", "route" to "bicycle", "network" to "icn", "id" to "456"),
                mapOf("name" to "Trail", "route" to "mtb"),
                mapOf("route" to "hiking"),
            ),
        )
        assertEquals(
            listOf(
                // a hiking route's relation: its Stages can be asked for; a cycling route's not
                WaymarkedRoute("Rheinsteig", RouteKind.HIKING, RouteNetwork.REGIONAL, "r123"),
                WaymarkedRoute("EV15", RouteKind.CYCLING, RouteNetwork.INTERNATIONAL),
                WaymarkedRoute("Trail", RouteKind.CYCLING, null),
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

    @Test
    fun `transit lines by ref and name, trains by their refs`() {
        val routes = waymarkedRoutes(
            listOf(
                mapOf("g" to "urban", "m" to "suburban", "ref" to "S11", "name" to "S11: Düsseldorf – Bergisch Gladbach"),
                mapOf("g" to "urban", "m" to "tram", "ref" to "4", "name" to "Lijn 4"),
                mapOf("g" to "rail", "refs" to "RE1 · RE5 · ICE"),
                mapOf("g" to "bus", "refs" to "130 · 132"),
                // without refs: by kind, once
                mapOf("g" to "rail"),
                mapOf("g" to "rail"),
            ),
        )
        assertEquals(
            listOf(
                WaymarkedRoute("S11: Düsseldorf – Bergisch Gladbach", RouteKind.SUBURBAN, null),
                WaymarkedRoute("4 Lijn 4", RouteKind.TRAM, null),
                WaymarkedRoute("RE1 · RE5 · ICE", RouteKind.RAIL, null),
                WaymarkedRoute("130 · 132", RouteKind.BUS, null),
                WaymarkedRoute("", RouteKind.RAIL, null),
            ),
            routes,
        )
        // the same ref on a tram and a bus: both
        assertEquals(
            listOf(WaymarkedRoute("1", RouteKind.TRAM, null), WaymarkedRoute("1", RouteKind.BUS, null)),
            waymarkedRoutes(
                listOf(
                    mapOf("g" to "urban", "m" to "tram", "ref" to "1"),
                    mapOf("g" to "bus", "refs" to "1"),
                ),
            ),
        )
        assertEquals("U2", lineName("U2", "U2"))
        assertEquals("Linie 7", lineName(null, "Linie 7"))
        assertEquals(null, lineName("", ""))
    }
}
