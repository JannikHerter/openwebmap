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

    /** The search index's answer: one fuel station on the route, one behind the car, one far off it. */
    private fun stations(on: LngLat, behind: LngLat) = """{"type":"FeatureCollection","features":[""" +
        listOf("Aral" to on, "Esso" to behind, "Far" to LngLat(on.lon + 0.05, on.lat)).joinToString(",") { (name, at) ->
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
        http.nearbyAnswer = stations(on = shape[60], behind = shape[5])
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
    fun `a place passed while the list was open is not added, the list is asked again`() {
        show(MainScreen(env))
        startTrip()
        show(NavigationScreen(env))
        val shape = state.route.shape
        driveTo(shape[20])
        http.nearbyAnswer = stations(on = shape[60], behind = shape[5])
        val places = show(AlongPlacesScreen(env, Category.FUEL))
        idle(500)
        val row = (places.onGetTemplate() as ListTemplate).rows().single()
        val asked = http.requests.count { it.startsWith("GET /api/search/reverse") }
        driveTo(shape[80])
        row.click()
        idle(1000)
        assertEquals(2, state.waypoints.size)
        assertTrue(http.requests.count { it.startsWith("GET /api/search/reverse") } > asked)
        // now behind the car: no longer offered
        assertTrue((places.onGetTemplate() as ListTemplate).rows().isEmpty())
    }

    @Test
    fun `no route to the stop - said, and the trip goes on as it was`() {
        show(MainScreen(env))
        startTrip()
        show(NavigationScreen(env))
        val shape = state.route.shape
        driveTo(shape[20])
        val before = state.route
        http.nearbyAnswer = stations(on = shape[60], behind = shape[5])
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
