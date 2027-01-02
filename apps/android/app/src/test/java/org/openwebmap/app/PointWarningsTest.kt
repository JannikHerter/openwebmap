package org.openwebmap.app

import android.os.Looper
import android.os.SystemClock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration
import java.time.Instant

class PointWarningsTest : ViewModelTestBase() {
    private val place = Place("test", "Rudolfplatz", LngLat(6.940605, 50.936596))
    private val warnings = "/api/places/v1/warnings"
    private val wind = """{"id":"wind","group":"WIND","severity":"severe","source":"dwd",
        "onset":"2026-12-03T18:00:00Z","expires":"2026-12-03T21:00:00Z"}"""
    private val rain = """{"id":"rain","group":"RAIN","severity":"severe","source":"dwd",
        "onset":"2026-12-03T20:50:00Z","expires":"2026-12-03T22:00:00Z"}"""

    private fun reply(alert: String = "") {
        http.on(warnings) { request ->
            val coverage = checkNotNull(request.param("points")).split(';').joinToString(",") { "\"covered\"" }
            ok("""{"warnings":[$alert],"coverage":[$coverage]}""")
        }
    }

    @Before
    fun open() {
        val start = Instant.parse("2026-12-03T20:45:00Z").toEpochMilli() - SystemClock.elapsedRealtime()
        container.clock = { start + SystemClock.elapsedRealtime() }
        vm.onStarted()
    }

    private fun advance(minutes: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMinutes(minutes))

    @Test
    fun `a cancellation and a new warning reach the open place without reloading its other details`() {
        reply(wind)
        vm.showPlace(place, lookupAddress = false)
        idle()
        assertEquals("wind", vm.ui.value.placeExtras.warnings?.warnings?.single()?.id)
        http.on(warnings) { HttpResponse(503, "") }
        advance(4)
        val kept = checkNotNull(vm.ui.value.placeExtras.warnings)
        assertEquals("wind", kept.warnings.single().id)
        assertTrue(kept.coverage.isEmpty())
        reply()
        advance(4)
        assertEquals(listOf("covered"), vm.ui.value.placeExtras.warnings?.coverage)
        assertTrue(vm.ui.value.placeExtras.warnings!!.warnings.isEmpty())
        reply(rain)
        advance(4)
        assertEquals("rain", vm.ui.value.placeExtras.warnings?.warnings?.single()?.id)
        assertEquals(4, http.to(warnings).size)
        assertEquals(1, http.to("/api/places/v1/forecast").size)
        assertEquals(1, http.to("/api/places/v1/air").size)
        vm.back()
        advance(4)
        assertEquals(4, http.to(warnings).size)
    }

    @Test
    fun `a sleeping phone catches up once on the same route without recalculating it`() {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        reply(wind)
        vm.directionsTo(place)
        idle()
        val route = checkNotNull(vm.ui.value.route)
        val points = http.to(warnings).single().param("points")
        val routes = http.to("/api/route/route").size
        assertEquals("wind", vm.ui.value.routeWarnings?.warnings?.single()?.id)
        vm.onStopped()
        advance(8)
        ShadowSystemClock.simulateDeepSleep(Duration.ofMinutes(10))
        assertEquals(1, http.to(warnings).size)
        reply(rain)
        vm.onStarted()
        idle()
        assertSame(route, vm.ui.value.route)
        assertEquals("rain", vm.ui.value.routeWarnings?.warnings?.single()?.id)
        vm.onStopped()
        vm.onStarted()
        idle()
        assertEquals(listOf(points, points), http.to(warnings).map { it.param("points") })
        assertEquals(routes, http.to("/api/route/route").size)
    }

    @Test
    fun `a small card leaves the route visible and a full one replaces it`() {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        vm.setSidePanel(true)
        reply(wind)
        vm.directionsTo(place)
        idle()
        val route = http.to(warnings).single().param("points")
        vm.showPlace(place, lookupAddress = false)
        idle()
        val point = http.to(warnings).last().param("points")
        assertTrue(vm.ui.value.tripCard)
        assertTrue(point != route)
        advance(4)
        assertEquals(listOf(route, point, route), http.to(warnings).map { it.param("points") })
        vm.showPlaceDetails()
        idle()
        advance(4)
        assertEquals(listOf(route, point, route, point, point), http.to(warnings).map { it.param("points") })
        vm.back()
        idle()
        assertEquals(listOf(route, point, route, point, point, route), http.to(warnings).map { it.param("points") })
    }

    @Test
    fun `going offline suspends polling but the warning still expires`() {
        reply(wind.replace("21:00", "20:47"))
        vm.showPlace(place, lookupAddress = false)
        idle()
        assertEquals("wind", vm.ui.value.placeExtras.warnings?.warnings?.single()?.id)
        vm.setOfflineMode(true)
        advance(8)
        assertTrue(vm.ui.value.placeExtras.warnings!!.warnings.isEmpty())
        assertEquals(1, http.to(warnings).size)
        reply(rain)
        vm.setOfflineMode(false)
        idle()
        assertEquals("rain", vm.ui.value.placeExtras.warnings?.warnings?.single()?.id)
        assertEquals(2, http.to(warnings).size)
    }
}
