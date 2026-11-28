package org.openwebmap.app.ui

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** When the routes of before stay on the directions panel while new ones are asked for. */
class RoutesShownTest {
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
