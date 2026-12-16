package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.testing.routeFixture

/** When the routes of before stay on the directions panel while new ones are asked for. */
class RoutesShownTest {
    @Test
    fun `later labels keep the geometry keys but a refreshed trip starts new checks even on the same road`() {
        val route = routeFixture("route/koeln-car.json")
        val labelled = route.copy(via = listOf("B55a"), baselineTimeS = 600.0)
        val refreshed = routeFixture("route/koeln-car.json")
        assertEquals(IdentityKey(route.shape), IdentityKey(labelled.shape))
        assertEquals(IdentityKey(route.maneuvers), IdentityKey(labelled.maneuvers))
        assertEquals(route, refreshed)
        assertNotEquals(IdentityKey(route.shape), IdentityKey(refreshed.shape))
        assertNotEquals(IdentityKey(route.maneuvers), IdentityKey(refreshed.maneuvers))
    }

    @Test
    fun `the old routes stay while new ones load, also while a position is waited for`() {
        assertTrue(keepsRoutesShown(RouteLoad.LOADING, routes = 2, transit = false))
        // "from my location" after the last position has grown old: up to a minute of waiting
        assertTrue(keepsRoutesShown(RouteLoad.LOCATING, routes = 2, transit = false))
    }

    @Test
    fun `nothing to keep without routes, for a train plan, or once there is an answer`() {
        assertFalse(keepsRoutesShown(RouteLoad.LOADING, routes = 0, transit = false))
        assertFalse(keepsRoutesShown(RouteLoad.LOADING, routes = 2, transit = true))
        for (load in listOf(RouteLoad.READY, RouteLoad.IDLE, RouteLoad.ERROR, RouteLoad.NO_ROUTE, RouteLoad.NO_LOCATION, RouteLoad.TOO_FAR, RouteLoad.OUTSIDE_REGION)) {
            assertFalse(load.name, keepsRoutesShown(load, routes = 2, transit = false))
        }
    }
}
