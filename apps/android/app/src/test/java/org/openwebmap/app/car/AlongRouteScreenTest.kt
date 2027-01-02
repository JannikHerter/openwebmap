package org.openwebmap.app.car

import androidx.car.app.model.ListTemplate
import androidx.car.app.model.Row
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.car.app.testing.TestAppManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Category

class AlongRouteScreenTest : CarTest() {
    private val state get() = container.navigation.state.value!!
    private fun ListTemplate.rows() = singleList!!.items.map { it as Row }

    /** The search index's answer: two fuel stations on the route, one far off it. */
    private fun stations(first: LngLat, second: LngLat) = """{"type":"FeatureCollection","features":[""" +
        listOf("Aral" to first, "Shell" to second, "Far" to LngLat(first.lon + 0.05, first.lat)).joinToString(",") { (name, at) ->
            """{"type":"Feature","geometry":{"type":"Point","coordinates":[${at.lon},${at.lat}]},"properties":{"name":"$name","osm_type":"N","osm_id":${name.length},"osm_key":"amenity","osm_value":"fuel"}}"""
        } + "]}"

    @Test
    fun `from the trip, a kind of place, then the places of that kind`() {
        show(MainScreen(env))
        startTrip()
        val nav = show(NavigationScreen(env))
        (nav.onGetTemplate() as NavigationTemplate).actionStrip!!.actions[0].click()
        idle()
        assertTrue(screens.top is AlongRouteScreen)
        val kinds = show(AlongRouteScreen(env))
        val kindRows = (kinds.onGetTemplate() as ListTemplate).rows()
        // as many as the car shows (often six): what a driver needs most comes first
        assertEquals(listOf("Gas stations", "Charging", "Restaurants", "Cafés", "Parking"), kindRows.take(5).map { it.title.toString() })
        kindRows[0].click()
        idle()
        assertTrue(screens.top is AlongPlacesScreen)
    }

    @Test
    fun `the places ahead on the route, the one picked is the next stop`() {
        show(MainScreen(env))
        startTrip()
        show(NavigationScreen(env))
        val shape = state.route.shape
        driveTo(shape[20])
        http.nearbyAnswer = stations(first = shape[60], second = shape[5])
        // (the screens are put up one by one: the library's test host leaves screens pushed by a tap uncreated)
        show(AlongRouteScreen(env))
        val places = show(AlongPlacesScreen(env, Category.FUEL))
        idle(500)
        val rows = (places.onGetTemplate() as ListTemplate).rows()
        // the one already passed and the one far off the route are not offered
        assertEquals(listOf("Aral"), rows.map { it.title.toString() })
        assertTrue(rows[0].texts[0].toString().startsWith("after "))
        assertTrue(http.requests.count { it.startsWith("GET /api/search/reverse") } >= 2)

        rows[0].click()
        idle(1000)
        // a new route through the stop, and back to the trip
        assertEquals(listOf("Your location", "Aral", "Rudolfplatz"), state.waypoints.map { it.name })
        assertTrue(screens.top is NavigationScreen)
    }

    @Test
    fun `charging nearby and on the way only offers the shared site to the driver`() {
        show(MainScreen(env))
        startTrip()
        val at = state.route.shape[60]
        http.nearbyAnswer = """{"features":[
            {"geometry":{"coordinates":[${at.lon},${at.lat}]},"properties":{"osm_type":"N","osm_id":1,"name":"Lockers","extra":{"bicycle":"yes"}}},
            {"geometry":{"coordinates":[${at.lon},${at.lat}]},"properties":{"osm_type":"N","osm_id":2,"name":"Shared","extra":{"bicycle":"yes","motorcar":"yes"}}}
        ]}"""
        val nearby = show(NearbyScreen(env, Category.CHARGING))
        idle(100)
        assertEquals(listOf("Shared"), (nearby.onGetTemplate() as ListTemplate).rows().map { it.title.toString() })

        val along = show(AlongPlacesScreen(env, Category.CHARGING))
        idle(500)
        assertEquals(listOf("Shared"), (along.onGetTemplate() as ListTemplate).rows().map { it.title.toString() })
    }

    @Test
    fun `a charging station missing from the index has a row and a credit in the car`() {
        show(MainScreen(env))
        startTrip()
        http.nearbyAnswer = """{"features":[]}"""
        http.chargersAlong = true
        val places = show(AlongPlacesScreen(env, Category.CHARGING))
        idle(500)
        val row = (places.onGetTemplate() as ListTemplate).rows().single()
        assertTrue(row.title.toString().startsWith("Charger "))
        assertTrue(row.texts[1].toString().contains("Bundesnetzagentur"))
        assertEquals(1, http.requests.count { it.startsWith("GET /api/places/v1/charging/along") })
    }

    @Test
    fun `driving with the list open updates distances and marks passed stations without searching again`() {
        show(MainScreen(env))
        startTrip()
        show(NavigationScreen(env))
        val shape = state.route.shape
        driveTo(shape[20])
        http.nearbyAnswer = stations(first = shape[60], second = shape[135])
        val places = show(AlongPlacesScreen(env, Category.FUEL))
        idle(500)
        val before = (places.onGetTemplate() as ListTemplate).rows()
        val asked = http.requests.count { it.startsWith("GET /api/search/reverse") }
        val host = carContext.getCarService(TestAppManager::class.java)
        val shown = host.templatesReturned.size
        assertEquals(listOf("after 550 m", "after 1.4 km"), before.map { it.texts.first().toString() })
        val drive = 21..82
        for (i in drive) {
            driveTo(shape[i])
            idle(1000)
        }
        val updates = host.templatesReturned.drop(shown).filter { it.first === places }.map { (it.second as ListTemplate).rows() }
        val after = updates.last()
        assertTrue(updates.size < drive.count())
        assertTrue(updates.zipWithNext().all { (a, b) -> a.map { it.texts } != b.map { it.texts } })
        for (rows in updates) assertEquals(before.map { it.title }, rows.map { it.title })
        assertEquals("Passed", after.first().texts.first().toString())
        assertNull(after.first().onClickDelegate)
        assertEquals("after 600 m", after.last().texts.first().toString())
        assertEquals(asked, http.requests.count { it.startsWith("GET /api/search/reverse") })
        after.last().click()
        idle(1000)
        assertEquals("Shell", state.waypoints[1].name)
    }

    @Test
    fun `a stop can be added from the square beside the start of the route`() {
        show(MainScreen(env))
        startTrip()
        show(NavigationScreen(env))
        driveTo(COLOGNE, speedMps = 0.0)
        assertTrue(state.progress?.onRoute == false)
        http.nearbyAnswer = stations(first = state.route.shape[60], second = state.route.shape[135])
        val places = show(AlongPlacesScreen(env, Category.FUEL))
        idle(500)
        val row = (places.onGetTemplate() as ListTemplate).rows().first()
        assertEquals("Distance unavailable", row.texts.first().toString())
        row.click()
        idle(1000)
        assertEquals("Aral", state.waypoints[1].name)
    }

    @Test
    fun `a reroute closes the list for the old route`() {
        show(MainScreen(env))
        startTrip()
        show(NavigationScreen(env))
        val kinds = show(AlongRouteScreen(env))
        val route = state.route
        http.nearbyAnswer = stations(first = route.shape[60], second = route.shape[135])
        val places = show(AlongPlacesScreen(env, Category.FUEL))
        idle(500)
        val row = (places.onGetTemplate() as ListTemplate).rows().first()
        repeat(3) { driveTo(LngLat(COLOGNE.lon, COLOGNE.lat + 0.01)) }
        assertNull((places.onGetTemplate() as ListTemplate).rows().first().onClickDelegate)
        idle(500)
        assertTrue(state.route !== route)
        assertTrue(screens.top === kinds)
        row.click()
        idle(500)
        assertEquals(2, state.waypoints.size)
    }

    @Test
    fun `a late tap on a passed place neither adds it nor repeats the search`() {
        show(MainScreen(env))
        startTrip()
        show(NavigationScreen(env))
        val shape = state.route.shape
        driveTo(shape[20])
        http.nearbyAnswer = stations(first = shape[60], second = shape[5])
        val places = show(AlongPlacesScreen(env, Category.FUEL))
        idle(500)
        val row = (places.onGetTemplate() as ListTemplate).rows().single()
        val asked = http.requests.count { it.startsWith("GET /api/search/reverse") }
        idle(21_000) // GPS lost: can't tell whether the station is still ahead
        val unavailable = (places.onGetTemplate() as ListTemplate).rows().single()
        assertEquals("Distance unavailable", unavailable.texts.first().toString())
        assertTrue(unavailable.onClickDelegate != null)
        driveTo(shape[80])
        idle(21_000) // Losing GPS must not make a passed station available again.
        assertEquals("Passed", (places.onGetTemplate() as ListTemplate).rows().single().texts.first().toString())
        row.click()
        idle(1000)
        assertEquals(2, state.waypoints.size)
        assertEquals(asked, http.requests.count { it.startsWith("GET /api/search/reverse") })
    }

    @Test
    fun `no route to the stop - said, and the trip goes on as it was`() {
        show(MainScreen(env))
        startTrip()
        show(NavigationScreen(env))
        val shape = state.route.shape
        driveTo(shape[20])
        val before = state.route
        http.nearbyAnswer = stations(first = shape[60], second = shape[5])
        val places = show(AlongPlacesScreen(env, Category.FUEL))
        idle(500)
        http.routeAnswer = HttpResponse(400, """{"error_code":442,"error":"No path could be found for input"}""")
        (places.onGetTemplate() as ListTemplate).rows()[0].click()
        idle(1000)
        assertTrue(state.route === before)
        assertEquals(2, state.waypoints.size)
        val toasts = carContext.getCarService(TestAppManager::class.java).toastsShown
        assertEquals("No route found.", toasts.last().toString())
    }

    @Test
    fun `the screens leave with the trip`() {
        show(MainScreen(env))
        startTrip()
        show(NavigationScreen(env))
        val kinds = show(AlongRouteScreen(env))
        container.navigation.stop()
        idle()
        assertNull(container.navigation.state.value)
        assertTrue(screens.top !is AlongRouteScreen)
        assertTrue(kinds.lifecycle.currentState == androidx.lifecycle.Lifecycle.State.DESTROYED)
    }
}
