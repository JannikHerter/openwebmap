package org.openwebmap.app.car

import android.graphics.Rect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.REGION_BOUNDS
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.map.NavigationIcon
import org.openwebmap.app.map.navigationPuck
import org.openwebmap.app.car.RecordingRenderer.Camera

class CarMapTest : CarTest() {
    private val map get() = env.map
    private val follow get() = renderer.camera as Camera.Follow

    @Test
    fun `nothing is drawn before the host gave a surface, everything when it does`() {
        map.setDark(true)
        map.onFix(Fix(COLOGNE, accuracyM = 30.0))
        assertNull(renderer.style)
        assertNull(renderer.camera)

        renderer.ready()
        assertEquals(Triple(true, container.settings.serverUrl, "en"), renderer.style)
        assertEquals(COLOGNE, renderer.me?.at)
        assertEquals(30.0, renderer.me?.accuracyM)
        assertNull(renderer.me?.bearing)
        assertNull(renderer.me?.icon)
        // idle: above the position, north up, flat, and there at once on a new map
        assertEquals(Camera.Follow(COLOGNE, 0.0, 15.0, 0.0, animate = false), renderer.camera)
    }

    @Test
    fun `without a position the map shows where the phone left off, or the countries`() {
        renderer.ready()
        assertEquals(Camera.Fit(REGION_BOUNDS), renderer.camera)

        container.settings.update { it.copy(camera = Triple(6.9, 50.9, 12.0)) }
        renderer.ready()
        assertEquals(Camera.Follow(LngLat(6.9, 50.9), 0.0, 12.0, 0.0, animate = false), renderer.camera)
    }

    @Test
    fun `the idle map follows the position until the driver moves it`() {
        renderer.ready()
        map.onFix(Fix(COLOGNE))
        val next = LngLat(6.96, 50.94)
        map.onFix(Fix(next))
        assertEquals(next, follow.at)
        assertEquals(next, renderer.me?.at)

        map.onMovedByUser()
        assertFalse(map.following)
        map.onFix(Fix(COLOGNE))
        // the dot moves on, the view stays where the driver put it
        assertEquals(COLOGNE, renderer.me?.at)
        assertEquals(next, follow.at)

        map.recenter()
        assertTrue(map.following)
        assertEquals(COLOGNE, follow.at)
    }

    @Test
    fun `zooming a following map changes the zoom it follows with`() {
        renderer.ready()
        map.onFix(Fix(COLOGNE))
        map.zoomBy(-2.0)
        assertEquals(13.0, follow.zoom, 1e-9)
        assertEquals(0.0, renderer.zoomedBy, 1e-9)
        map.onFix(Fix(LngLat(6.96, 50.94)))
        assertEquals(13.0, follow.zoom, 1e-9)

        // a map the driver has moved is zoomed where it is
        map.onMovedByUser()
        map.onZoomedByUser(1.0, null)
        assertEquals(1.0, renderer.zoomedBy, 1e-9)
    }

    @Test
    fun `a continuous pinch keeps up with the fingers even without a focus point`() {
        renderer.ready()
        map.onFix(Fix(COLOGNE))
        repeat(4) { map.onZoomedByUser(0.25, null) }
        assertEquals(16.0, follow.zoom, 1e-9)
        assertFalse(follow.animate)
        map.onMovedByUser()
        map.zoomBy(1.0)
        assertTrue(renderer.zoomAnimated)
        repeat(4) { map.onZoomedByUser(-0.25, null) }
        assertFalse(renderer.zoomAnimated)
        assertEquals(0.0, renderer.zoomedBy, 1e-9)
    }

    @Test
    fun `the preview shows the offered routes and fits them`() {
        renderer.ready()
        map.onFix(Fix(COLOGNE))
        val routes = routes()
        map.showPreview(routes, 0, RUDOLFPLATZ)
        assertEquals(routes, renderer.routes)
        assertEquals(0, renderer.selected)
        assertEquals(listOf(RUDOLFPLATZ to "destination"), renderer.markers)
        val box = (renderer.camera as Camera.Fit).box
        assertTrue(routes.all { r -> r.shape.all(box::contains) })
        assertTrue(box.contains(RUDOLFPLATZ.lngLat))

        // choosing the other route highlights it and leaves the view alone
        val moves = renderer.cameraMoves
        map.showPreview(routes, 1, RUDOLFPLATZ)
        assertEquals(1, renderer.selected)
        map.onFix(Fix(COLOGNE))
        assertEquals(moves, renderer.cameraMoves)

        map.clearPreview()
        assertTrue(renderer.routes.isEmpty())
        assertTrue(renderer.markers.isEmpty())
        assertEquals(COLOGNE, follow.at)
    }

    @Test
    fun `the rest of the way is dotted where no road leads to the place`() {
        renderer.ready()
        map.onFix(Fix(COLOGNE))
        val routes = routes()
        map.showPreview(routes, 0, RUDOLFPLATZ)
        assertEquals(emptyList<List<LngLat>>(), renderer.routeGaps)

        val hut = RUDOLFPLATZ.copy(id = "hut", lngLat = LngLat(6.92, 50.93))
        map.showPreview(routes, 0, hut)
        assertEquals(listOf(listOf(routes[0].shape.last(), hut.lngLat)), renderer.routeGaps)
        // the car stands far from the road the route begins on
        val field = LngLat(6.99, 50.95)
        map.showPreview(routes, 0, RUDOLFPLATZ, from = field)
        assertEquals(listOf(listOf(routes[0].shape.first(), field)), renderer.routeGaps)
        map.clearPreview()
        assertEquals(emptyList<List<LngLat>>(), renderer.routeGaps)

        // the trip's own are back after a preview, also while no new route is found
        startTrip()
        val trip = container.navigation.state.value!!.let { it.copy(waypoints = it.waypoints.dropLast(1) + hut) }
        map.onNav(trip)
        val gap = listOf(listOf(trip.route.shape.last(), hut.lngLat))
        assertEquals(gap, renderer.routeGaps)
        map.onNav(trip.copy(status = RouteStatus.FAILED))
        map.showPreview(routes, 0, RUDOLFPLATZ)
        assertEquals(emptyList<List<LngLat>>(), renderer.routeGaps)
        map.clearPreview()
        assertEquals(gap, renderer.routeGaps)
    }

    @Test
    fun `a preview opened during a trip shows its own routes, and the trip again when it closes`() {
        renderer.ready()
        startTrip()
        map.onNav(container.navigation.state.value)
        val trip = container.navigation.state.value!!
        assertEquals(listOf(trip.route), renderer.routes)

        // while navigating the position sits low in the free part (more road ahead)
        val navigating = renderer.padding
        // "navigate to X" arrives while driving: what the template offers is what the map shows
        val offered = routes()
        val other = RUDOLFPLATZ.copy(id = "other", name = "Elsewhere")
        map.showPreview(offered, 0, other)
        assertEquals(offered, renderer.routes)
        // the routes fit into all that is free: no "road ahead" part in a preview
        assertTrue(renderer.padding!![1] < navigating!![1])
        assertEquals(listOf(other to "destination"), renderer.markers)
        assertTrue(renderer.camera is Camera.Fit)

        map.clearPreview()
        assertEquals(navigating, renderer.padding)
        assertEquals(listOf(trip.route), renderer.routes)
        assertEquals(listOf(RUDOLFPLATZ to "destination"), renderer.markers)
        assertEquals(trip.position, follow.at)
    }

    @Test
    fun `the trip sets the icon even at the same position, with compass direction only on foot`() {
        renderer.ready()
        startTrip()
        val trip = container.navigation.state.value!!
        val truck = trip.copy(options = trip.options.copy(vehicle = Vehicle.TRUCK))
        map.onNav(truck)
        assertEquals(NavigationIcon.TRUCK, renderer.me?.icon)
        val bike = truck.copy(route = trip.route.copy(mode = TravelMode.BIKE))
        map.onNav(bike)
        assertEquals(NavigationIcon.BIKE, renderer.me?.icon)
        assertNull(bike.navigationPuck(45.0)?.heading)
        val walk = trip.copy(route = trip.route.copy(mode = TravelMode.WALK))
        assertEquals(NavigationIcon.WALK, walk.navigationPuck()?.icon)
        val chair = walk.copy(options = walk.options.copy(wheelchair = true)).navigationPuck(45.0)!!
        assertEquals(NavigationIcon.WHEELCHAIR, chair.icon)
        assertEquals(walk.progress!!.bearingDeg, chair.bearing!!, 1e-9)
        assertEquals(45.0, chair.heading)
    }

    @Test
    fun `north up centres the trip while the car still points down the road`() {
        container.settings.update { it.copy(navigationNorthUp = true) }
        renderer.ready(800, 480, Rect(300, 0, 800, 400))
        startTrip()
        val state = container.navigation.state.value!!
        map.onNav(state)
        assertEquals(listOf(300, 0, 0, 80), renderer.padding)
        assertEquals(Camera.Follow(state.position!!, 0.0, 17.0, 0.0, animate = true), follow)
        map.onMovedByUser()
        driveTo(state.route.shape[10], speedMps = 30.0)
        val next = container.navigation.state.value!!
        map.onNav(next)
        map.recenter()
        assertEquals(Camera.Follow(next.position!!, 0.0, 15.5, 0.0, animate = true), follow)
        assertEquals(next.progress!!.bearingDeg, renderer.me!!.bearing!!, 1e-9)
    }

    @Test
    fun `the next turn is on the car map only while following the trip`() {
        renderer.ready(800, 480, Rect(300, 0, 800, 400))
        startTrip()
        val state = container.navigation.state.value!!
        val progress = checkNotNull(state.progress)
        val next = state.maneuvers.first().copy(type = 15, beginShapeIndex = 1, endShapeIndex = 10)
        map.onNav(state.copy(progress = progress.copy(next = next, after = null, distanceToNextM = 30.0)))
        val arrow = renderer.turnArrow
        assertTrue(arrow.isNotEmpty())
        assertEquals(arrow.first(), arrow.last())
        map.onMovedByUser()
        assertTrue(renderer.turnArrow.isEmpty())
        map.recenter()
        assertEquals(arrow, renderer.turnArrow)
        assertTrue(renderer.camera is Camera.Follow)
        map.onNav(state.copy(arrived = true))
        assertTrue(renderer.turnArrow.isEmpty())
        assertNull(renderer.camera)
    }

    @Test
    fun `the camera rides the route, including a stop reported at the same spot`() {
        renderer.ready()
        startTrip()
        val trip = checkNotNull(container.navigation.state.value)
        val moving = trip.copy(fix = checkNotNull(trip.fix).copy(speedMps = 12.0))
        map.onNav(moving)
        assertTrue(renderer.rideShape === trip.route.shape)
        assertEquals(trip.progress!!.snap, renderer.rideView?.snap)
        assertEquals(12.0, renderer.rideView?.speedMps)
        val moves = renderer.cameraMoves
        map.onNav(moving.copy())
        assertEquals(moves, renderer.cameraMoves)
        val stopped = moving.copy(fix = moving.fix!!.copy(speedMps = 0.0))
        map.onNav(stopped)
        assertEquals(0.0, renderer.rideView?.speedMps)
        map.onMovedByUser()
        assertNull(renderer.rideView)
        map.onNav(moving)
        assertNull(renderer.rideView)
        map.recenter()
        assertEquals(12.0, renderer.rideView?.speedMps)
        map.onNav(moving.copy(arrived = true))
        assertNull(renderer.rideView)
    }

    @Test
    fun `a trip is followed from behind, tilted, further out when fast`() {
        renderer.ready(800, 480, Rect(300, 0, 800, 400))
        assertEquals(listOf(300, 0, 0, 80), renderer.padding)
        container.navigation.state.value.let { assertNull(it) }
        startTrip()
        map.onNav(container.navigation.state.value)
        val state = container.navigation.state.value!!
        assertEquals(listOf(state.route), renderer.routes)
        assertEquals(listOf(RUDOLFPLATZ to "destination"), renderer.markers)
        assertEquals(NavigationIcon.CAR, renderer.me?.icon)
        assertEquals(state.position, renderer.me?.at)
        assertEquals(state.progress!!.bearingDeg, renderer.me!!.bearing!!, 1e-9)
        assertEquals(17.0, follow.zoom, 1e-9)
        assertEquals(50.0, follow.tilt, 1e-9)
        assertEquals(state.progress!!.bearingDeg, follow.bearing, 1e-9)
        // the position sits in the lower part of what the templates leave free
        assertEquals(listOf(300, 120, 0, 80), renderer.padding)

        driveTo(state.route.shape[10], speedMps = 30.0)
        map.onNav(container.navigation.state.value)
        assertEquals(15.5, follow.zoom, 1e-9)

        map.zoomBy(1.0)
        assertEquals(16.5, follow.zoom, 1e-9)

        // the route is sent once, not with every fix
        val updates = renderer.routeUpdates
        driveTo(state.route.shape[12], speedMps = 30.0)
        map.onNav(container.navigation.state.value)
        assertEquals(updates, renderer.routeUpdates)

        map.onMovedByUser()
        val moves = renderer.cameraMoves
        driveTo(state.route.shape[14])
        map.onNav(container.navigation.state.value)
        assertEquals(moves, renderer.cameraMoves)

        // the trip ends: flat and north up above the position again, with the idle padding
        container.navigation.stop()
        map.onNav(null)
        map.onFix(Fix(COLOGNE))
        assertTrue(renderer.routes.isEmpty())
        assertEquals(Camera.Follow(COLOGNE, 0.0, 15.0, 0.0, animate = true), renderer.camera)
        assertEquals(listOf(300, 0, 0, 80), renderer.padding)
    }

    @Test
    fun `the way driven is drawn in its own colour up to the position, and goes with the trip`() {
        renderer.ready()
        startTrip()
        map.onNav(container.navigation.state.value)
        val route = container.navigation.state.value!!.route
        driveTo(route.shape[10])
        map.onNav(container.navigation.state.value)
        val state = container.navigation.state.value!!
        val traveled = renderer.traveled!!
        assertEquals(route.shape.first(), traveled.first())
        assertEquals(state.position, traveled.last())
        assertEquals(route.shape.take(state.progress!!.snap.index + 1), traveled.dropLast(1))

        container.navigation.stop()
        map.onNav(null)
        assertNull(renderer.traveled)
    }

    @Test
    fun `a new surface gets everything again`() {
        renderer.ready()
        map.onFix(Fix(COLOGNE))
        val routes = routes()
        map.showPreview(routes, 1, RUDOLFPLATZ)
        map.onMovedByUser()
        val updates = renderer.routeUpdates

        renderer.ready(1280, 720)
        assertEquals(updates + 1, renderer.routeUpdates)
        assertEquals(1, renderer.selected)
        assertTrue(renderer.camera is Camera.Fit)
        assertTrue(map.following)
    }

    @Test
    fun `the traffic of the view is drawn when the map is there, and again on a new surface`() {
        val segment = org.openwebmap.app.core.api.FlowSegment(1L, org.openwebmap.app.core.api.FlowLevel.JAM, 12.0, listOf(COLOGNE, RUDOLFPLATZ.lngLat))
        map.setTraffic(listOf(segment), emptyList())
        assertEquals(emptyList<Any>(), renderer.flow)
        renderer.ready()
        assertEquals(listOf(segment), renderer.flow)
        renderer.ready(1280, 720)
        assertEquals(listOf(segment), renderer.flow)
        map.setTraffic(emptyList(), emptyList())
        assertEquals(emptyList<Any>(), renderer.flow)
    }

    @Test
    fun `an area that leaves nearly no map is not used as padding`() {
        renderer.ready(800, 480, Rect(0, 0, 800, 480))
        renderer.listener!!.onAreaChanged(800, 480, Rect(700, 0, 800, 480))
        assertEquals(listOf(0, 0, 0, 0), renderer.padding)
    }
}
