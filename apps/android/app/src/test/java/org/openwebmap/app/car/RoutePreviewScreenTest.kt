@file:Suppress("DEPRECATION") // the template under test, see RoutePreviewScreen

package org.openwebmap.app.car

import androidx.car.app.OnDoneCallback
import androidx.car.app.model.DistanceSpan
import androidx.car.app.model.DurationSpan
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.car.app.navigation.model.RoutePreviewNavigationTemplate
import androidx.car.app.testing.ScreenController
import androidx.lifecycle.Lifecycle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.BUILT_IN_REGION
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.setServedRegion
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.car.RecordingRenderer.Camera
import org.openwebmap.app.car.RoutePreviewScreen.Target
import org.openwebmap.app.testing.fixtureJson
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.withTripTime

class RoutePreviewScreenTest : CarTest() {
    private fun RoutePreviewScreen.template() = onGetTemplate() as RoutePreviewNavigationTemplate
    private fun preview(target: Target = Target.Known(RUDOLFPLATZ), asks: Boolean = true): RoutePreviewScreen {
        renderer.ready()
        val screen = show(RoutePreviewScreen(env, target))
        // loading for as long as the server is asked
        assertEquals(asks, screen.template().isLoading)
        idle(500)
        return screen
    }

    private fun RoutePreviewScreen.problem(): String {
        val template = template()
        assertFalse(template.isLoading)
        assertTrue(template.itemList!!.items.isEmpty())
        assertEquals("Try again", template.navigateAction!!.title.toString())
        return template.itemList!!.noItemsMessage.toString()
    }

    @Test
    fun `a route the phone computed says so`() {
        // the phone's own router answered (RoutingHttp marks those answers)
        val recorded = HttpResponse(200, (http.routeAnswer ?: HttpResponse(200, http.routes)).body, local = true)
        http.routeAnswer = recorded
        val rows = preview().template().itemList!!.rows
        assertTrue(rows.isNotEmpty())
        assertTrue(rows.all { row -> row.texts.any { it.toString() == "Calculated on the phone: without live traffic and closures." } })
    }

    @Test
    fun `the route draws before the road labels and the host gets one complete list`() {
        renderer.ready()
        val screen = show(RoutePreviewScreen(env, Target.Known(RUDOLFPLATZ)))
        // The recorded route takes 30 ms, its road labels another 30.
        idle(40)
        assertEquals(2, renderer.routes.size)
        assertTrue(screen.template().isLoading)
        val line = renderer.routes.first().shape
        val moves = renderer.cameraMoves
        idle(1_000)
        assertFalse(screen.template().isLoading)
        assertSame(line, renderer.routes.first().shape)
        assertEquals(moves, renderer.cameraMoves)
    }

    @Test
    fun `the first map line starts the probes and Start waits for one complete list`() {
        val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")
        http.routeAnswer = ok(recorded.toString())
        location.emit(Fix(LngLat(9.402225, 48.234986), speedMps = 0.0, accuracyM = 5.0))
        renderer.ready()
        val screen = show(RoutePreviewScreen(env, Target.Known(RUDOLFPLATZ.copy(lngLat = LngLat(9.211414, 48.491951)))))
        // One 30 ms gateway round trip. The road lookup and all three probes are in flight.
        idle(40)
        val first = renderer.routes.single().shape
        assertTrue(screen.template().isLoading)
        assertEquals(5, http.requests.count { it == "POST /api/route/route" })
        http.routeAnswer = ok(recorded.getValue("holzelfingen").toString())
        idle(30)
        assertTrue(screen.template().isLoading) // the extra route's label
        idle(30)
        val complete = screen.template()
        assertEquals("Start", complete.navigateAction!!.title.toString())
        assertEquals(2, complete.itemList!!.items.size)
        assertSame(first, renderer.routes.first().shape)
        assertEquals(listOf("r0", "r1"), renderer.routes.map { it.id })
    }

    @Test
    fun `switching servers removes an early preview and retry resolves the spoken destination again`() {
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        renderer.ready()
        val screen = show(RoutePreviewScreen(env, Target.Query("Rudolfplatz Köln")))
        // Finding the destination and getting the line take 30 ms each. Labels are pending.
        idle(70)
        assertTrue(screen.template().isLoading)
        assertTrue(renderer.routes.isNotEmpty())
        val count = http.requests.size
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle(500)
        assertEquals("Routing is not available right now.", screen.problem())
        assertTrue(renderer.routes.isEmpty())
        assertTrue(renderer.markers.isEmpty())
        assertEquals(count, http.requests.size)

        screen.template().navigateAction!!.click()
        idle(500)
        assertTrue(http.requests.drop(count).first().startsWith("GET /api/search/api "))
        assertEquals("Start", screen.template().navigateAction!!.title.toString())
        assertTrue(renderer.routes.isNotEmpty())
    }

    @Test
    fun `routes with time, distance and their roads, drawn on the map`() {
        // Same distance, but the second route is faster.
        http.routeAnswer = HttpResponse(200, withTripTime(http.routes, 510.0))
        val screen = preview()
        val template = screen.template()
        assertEquals("Rudolfplatz", template.title.toString())
        assertEquals("Start", template.navigateAction!!.title.toString())
        assertEquals(4, template.mapActionStrip!!.actions.size)
        val rows = template.itemList!!.rows
        assertEquals(2, rows.size)
        assertEquals(1, template.itemList!!.selectedIndex)
        assertEquals(1, renderer.selected)
        val title = rows[1].title!!
        val spans = title.spans.map { it.carSpan }
        assertEquals(402L, (spans.first { it is DurationSpan } as DurationSpan).durationSeconds)
        assertEquals(carDistance(2043.0), (spans.first { it is DistanceSpan } as DistanceSpan).distance)
        assertTrue(rows[0].texts.first().toString().startsWith("via "))
        assertTrue(rows[1].texts.first().toString().startsWith("Fastest · Shortest · via "))

        assertEquals(2, renderer.routes.size)
        assertEquals(RUDOLFPLATZ, renderer.markers.single().first)
        assertTrue(renderer.camera is Camera.Fit)
    }

    @Test
    fun `a slower alternative gets its own traffic comparison once when chosen`() {
        http.routeAnswer = ok(fixtureJson("route/koeln-duesseldorf-alternatives.json").toString())
        val screen = preview()
        fun traces() = http.requests.count { it == "POST /api/route/trace_route" }
        fun select(index: Int) = screen.template().itemList!!.onSelectedDelegate!!.sendSelected(index, object : OnDoneCallback {})
        assertEquals(0, traces())
        select(1)
        idle(30) // one trace, 400 s without traffic against 2698 s live
        assertEquals("38 min slower due to traffic", screen.template().itemList!!.rows[1].texts.last().toString())
        select(0)
        select(1)
        assertEquals(1, traces())
    }

    @Test
    fun `choosing a route highlights it, and Start drives it as the phone would`() {
        val screen = preview()
        screen.template().itemList!!.onSelectedDelegate!!.sendSelected(1, object : OnDoneCallback {})
        idle()
        assertEquals(1, renderer.selected)
        assertEquals(1, screen.template().itemList!!.selectedIndex)
        val chosen = renderer.routes[1]

        screen.template().navigateAction!!.click()
        idle()
        val trip = container.navigation.state.value!!
        assertSame(chosen, trip.route)
        assertFalse(trip.simulated)
        assertTrue(trip.waypoints.first().isMyLocation)
        // from where the car is (the routes were asked for from there), not from the road
        // point the route begins on
        assertEquals(COLOGNE, trip.waypoints.first().lngLat)
        assertEquals(RUDOLFPLATZ, trip.waypoints.last())
        assertEquals(RUDOLFPLATZ, container.places.places.value.recent.first())
        assertTrue(screens.top is NavigationScreen)
        assertEquals(2, screens.stackSize)
    }

    @Test
    fun `pausing recent places on the phone also applies to a route already previewed in the car`() {
        val screen = preview()
        container.settings.update { it.copy(rememberRecent = false) }
        screen.template().navigateAction!!.click()
        idle()
        assertEquals(RUDOLFPLATZ, container.navigation.state.value!!.waypoints.last())
        assertTrue(container.places.places.value.recent.isEmpty())
    }

    @Test
    fun `a trip started while the host drives by itself is a simulated one`() {
        env.autoDrive = true
        val screen = preview()
        screen.template().navigateAction!!.click()
        idle()
        assertTrue(container.navigation.state.value!!.simulated)
    }

    @Test
    fun `leaving the preview takes its routes off the map`() {
        renderer.ready()
        val controller = ScreenController(RoutePreviewScreen(env, Target.Known(RUDOLFPLATZ))).moveToState(Lifecycle.State.RESUMED)
        idle(500)
        assertEquals(2, renderer.routes.size)
        controller.moveToState(Lifecycle.State.DESTROYED)
        idle()
        assertTrue(renderer.routes.isEmpty())
        assertTrue(renderer.markers.isEmpty())
    }

    @Test
    fun `an electric car whose range falls short is offered charging stops, which become stops of the trip`() {
        container.settings.update { it.copy(routeOptions = RouteOptions(evRangeKm = 2)) }
        http.chargersAlong = true
        val screen = preview()
        // 2 km in the city at 10 degrees take up to 3.5 km of the range, 1.6 are usable
        assertTrue(screen.template().itemList!!.rows.all { row -> row.texts.any { "Longer than the range" in it.toString() } })
        val offer = screen.template().actionStrip!!.actions.single()
        assertEquals("Charging stops", offer.title.toString())
        offer.click()
        idle()
        assertTrue(screen.template().isLoading)
        idle(1000)
        val template = screen.template()
        assertNull(template.actionStrip)
        for (row in template.itemList!!.rows) {
            // Both short charges take the minimum five minutes. The host formats the total.
            val duration = row.title!!.spans.map { it.carSpan }.filterIsInstance<DurationSpan>().single()
            assertEquals(402L + 10 * 60, duration.durationSeconds)
            assertEquals("Charging stops: 2 (≈ 10 min)", row.texts.single().toString())
        }
        // The named stops remain on the map and in the trip.
        assertEquals(listOf("charge", "charge", "destination"), renderer.markers.map { it.second })
        assertTrue(renderer.markers.dropLast(1).all { it.first.name.startsWith("Charger ") })
        template.navigateAction!!.click()
        idle()
        val trip = container.navigation.state.value!!
        assertEquals(4, trip.waypoints.size)
        assertTrue(trip.waypoints.drop(1).dropLast(1).all { it.category == "amenity=charging_station" })
        assertEquals(RUDOLFPLATZ, trip.waypoints.last())
        // Start keeps the same ten minutes in both destination estimates.
        val expected = Math.round(trip.progress!!.remainingS + 10 * 60)
        val navigation = (screens.top as NavigationScreen).onGetTemplate() as NavigationTemplate
        assertEquals(expected, navigation.destinationTravelEstimate!!.remainingTimeSeconds)
        assertEquals(expected, carTrip(carContext, trip, "en").destinationTravelEstimates.single().remainingTimeSeconds)
        val waiting = carTrip(carContext, trip.copy(progress = null, fix = null), "en")
        assertEquals(402L + 10 * 60, waiting.destinationTravelEstimates.single().remainingTimeSeconds)
    }

    @Test
    fun `chargers that cannot be looked up are said for that route, which stays the one chosen`() {
        container.settings.update { it.copy(routeOptions = RouteOptions(evRangeKm = 2)) }
        val screen = preview()
        screen.template().itemList!!.onSelectedDelegate!!.sendSelected(1, object : OnDoneCallback {})
        idle()
        val chosen = renderer.routes[1]
        screen.template().actionStrip!!.actions.single().click()
        idle(1000)
        val template = screen.template()
        assertEquals(1, template.itemList!!.selectedIndex)
        assertEquals(1, renderer.selected)
        val rows = template.itemList!!.rows
        assertTrue(rows[1].texts.any { "Chargers can" in it.toString() })
        // the other route was not tried: it still falls short, and the offer stays for it
        assertTrue(rows[0].texts.any { "Longer than the range" in it.toString() })
        assertNotNull(template.actionStrip)
        // the trip without them can still be started, on the route chosen
        template.navigateAction!!.click()
        idle()
        val trip = container.navigation.state.value!!
        assertSame(chosen, trip.route)
        assertEquals(2, trip.waypoints.size)
    }

    @Test
    fun `no route through the chargers keeps the routes without them`() {
        container.settings.update { it.copy(routeOptions = RouteOptions(evRangeKm = 2)) }
        http.chargersAlong = true
        val screen = preview()
        http.routeAnswer = HttpResponse(400, """{"error_code":442,"error":"No path could be found for input"}""")
        screen.template().actionStrip!!.actions.single().click()
        idle(1000)
        val template = screen.template()
        assertEquals("Start", template.navigateAction!!.title.toString())
        assertEquals(2, template.itemList!!.rows.size)
        assertTrue(template.itemList!!.rows[0].texts.any { "No fast charger" in it.toString() })
        assertEquals(2, renderer.routes.size)
    }

    @Test
    fun `a traffic delay follows the charging summary without adding a station list`() {
        container.settings.update { it.copy(routeOptions = RouteOptions(evRangeKm = 2)) }
        http.chargersAlong = true
        http.usualTimeS = 60.0
        val screen = preview()
        screen.template().actionStrip!!.actions.single().click()
        idle(1000)
        val row = screen.template().itemList!!.rows[0]
        assertEquals("Charging stops: 2 (≈ 10 min) · 6 min slower due to traffic", row.texts.single().toString())
    }

    @Test
    fun `a router that fails on the way through the chargers is not said to be a missing charger`() {
        container.settings.update { it.copy(routeOptions = RouteOptions(evRangeKm = 2)) }
        http.chargersAlong = true
        val screen = preview()
        http.routeAnswer = HttpResponse(500, "")
        screen.template().actionStrip!!.actions.single().click()
        idle(1000)
        val template = screen.template()
        assertEquals(2, template.itemList!!.rows.size)
        assertTrue(template.itemList!!.rows[0].texts.any { "Routing is not available right now." in it.toString() })
        assertTrue(template.itemList!!.rows[0].texts.none { "No fast charger" in it.toString() })
        // worth trying again: the action stays
        assertEquals("Charging stops", template.actionStrip!!.actions.single().title.toString())
    }

    @Test
    fun `no route and too far are said as such`() {
        http.routeAnswer = HttpResponse(400, """{"error_code":442,"error":"No path could be found for input"}""")
        assertEquals("No route found.", preview().problem())
        http.routeAnswer = HttpResponse(400, """{"error_code":154,"error":"Path distance exceeds the max distance limit"}""")
        assertEquals("The destination is too far away for a route.", preview().problem())
        assertTrue(renderer.routes.isEmpty())
    }

    @Test
    fun `no connection can be tried again`() {
        http.offline = true
        val screen = preview()
        assertEquals("Routing is not available right now.", screen.problem())
        http.offline = false
        screen.template().navigateAction!!.click()
        idle()
        assertTrue(screen.template().isLoading)
        idle(500)
        assertEquals(2, screen.template().itemList!!.items.size)
    }

    @Test
    fun `a destination the router has no road to is explained by its country`() {
        // beyond the distance limit too: the router isn't asked
        val far = Place(id = "test:outside", name = "Kyiv", lngLat = LngLat(30.52, 50.45))
        setServedRegion(BUILT_IN_REGION.copy(roadLimitM = 1_500_000.0))
        try {
            assertEquals("No route: OpenWebMap doesn't cover this country yet (Ukraine).", preview(Target.Known(far), asks = false).problem())
        } finally {
            setServedRegion(BUILT_IN_REGION)
        }
        http.routeAnswer = HttpResponse(400, """{"error_code":442,"error":"No path could be found for input"}""")
        val near = Place(id = "test:near", name = "Minsk", lngLat = LngLat(27.56, 53.9))
        assertEquals("No route: OpenWebMap doesn't cover this country yet (Belarus).", preview(Target.Known(near)).problem())
        val sea = Place(id = "test:sea", name = "Sea", lngLat = LngLat(-30.0, 46.5))
        assertEquals("A stop is outside the area where OpenWebMap can plan routes.", preview(Target.Known(sea)).problem())
    }

    @Test
    fun `without a position it says so`() {
        location.hasPermission = false
        assertEquals("Your position can't be found right now.", preview(asks = false).problem())
    }

    @Test
    fun `words from another app go to their best match`() {
        val screen = preview(Target.Query("Rudolfplatz Köln"))
        idle(2_000)
        val template = screen.template()
        assertEquals("Rudolfplatz", template.title.toString())
        assertEquals(2, template.itemList!!.items.size)
        assertEquals("Rudolfplatz", renderer.markers.single().first.name)
    }

    @Test
    fun `words nothing is found for`() {
        val screen = preview(Target.Query("nowhere at all"))
        idle(2_000)
        assertEquals("No results", screen.problem())
        assertEquals("nowhere at all", screen.template().title.toString())
    }

    @Test
    fun `hosts before car API 4 get the preview without map buttons`() {
        apiLevel(2)
        val template = preview().template()
        assertNull(template.mapActionStrip)
        assertNotNull(template.navigateAction)
    }
}
