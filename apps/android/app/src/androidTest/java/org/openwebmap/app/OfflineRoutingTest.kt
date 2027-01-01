package org.openwebmap.app

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode

/**
 * Offline for real: downloads the small test region "koeln" from the local stack
 * (`REGION=$'koeln\tKöln\t6.8,50.85,7.1,51.05' scripts/data/build-offline.sh koeln`, 250 MB)
 * and has Valhalla on the device answer a route from its tiles. Needs the stack, so it only
 * runs when asked for: `-Pandroid.testInstrumentationRunnerArguments.owmOffline=true`.
 */
@RunWith(AndroidJUnit4::class)
class OfflineRoutingTest {
    private val app: OwmApp get() = ApplicationProvider.getApplicationContext()
    private val wanted = InstrumentationRegistry.getArguments().getString("owmOffline") == "true"

    @Test
    fun aDownloadedRegionAnswersRoutesWithoutTheServer() {
        assumeTrue("needs the local stack with the koeln region", wanted)
        app.getSharedPreferences("settings", 0).edit().clear().commit()
        // This explicitly requested download comes from the test stack on the host.
        val container = AppContainer(app, onlineOverride = true)
        runBlocking {
            val region = container.offline.available()?.firstOrNull { it.id == "koeln" }
            assertNotNull("the server offers no region 'koeln'", region)
            container.offline.start(region!!)
            withTimeout(600_000) { container.offline.installed.first { list -> list.any { it.id == "koeln" } } }
            assertEquals(region.routingBytes, container.offline.routingFile(region).length())

            // offline mode: the server is not asked (it would answer, here)
            container.settings.update { it.copy(offline = true) }
            val dom = LngLat(6.9583, 50.9413)
            val rudolfplatz = LngLat(6.9389, 50.9366)
            val waypoints = listOf(dom, rudolfplatz)
            // Mode tabs ask the same engine for the journey without generating its turns.
            val estimates = container.router.modeDurations(waypoints, RouteOptions(), skip = null)
            val routes = container.router.routes(waypoints, TravelMode.CAR, RouteOptions())
            val route = routes.first()
            assertTrue(route.onPhone)
            assertEquals(route.timeS, checkNotNull(estimates[TravelMode.CAR]).seconds, 1.0)
            assertTrue("a route of 1–5 km, got ${route.lengthM} m", route.lengthM in 1_000.0..5_000.0)
            assertTrue(route.maneuvers.size >= 3)
            assertTrue(route.shape.size > 10)
            // by bike and on foot too; the phone has no heights (no elevation tiles): no
            // profile rather than one of made-up values
            for (mode in listOf(TravelMode.BIKE, TravelMode.WALK)) {
                val other = container.router.routes(waypoints, mode, RouteOptions()).first()
                assertEquals(other.timeS, checkNotNull(estimates[mode]).seconds, 1.0)
                assertTrue("a $mode route of 1–5 km, got ${other.lengthM} m", other.lengthM in 1_000.0..5_000.0)
                assertTrue(other.onPhone)
                other.elevation?.let { e -> assertTrue("heights of $mode: ${e.heightsM.take(5)}", e.heightsM.all { it in -500.0..5_000.0 }) }
            }
            // … and what navigation asks while driving: the speed limits along the route
            val limits = container.router.speedLimits(route)
            assertNotNull(limits)
            // a trip that leaves the region is not one the phone can answer: the server is asked
            // (and here it answers)
            val far = container.router.routes(listOf(dom, LngLat(6.7735, 51.2277)), TravelMode.CAR, RouteOptions())
            assertTrue(far.first().lengthM > 20_000)
            // the engine has the region's routing tiles open (mapped into memory) …
            fun mapped() = java.io.File("/proc/self/maps").readLines().count { it.contains(".routing.tar") }
            assertTrue("the routing tiles are mapped while in use", mapped() > 0)
            // … and lets go of them when the region is deleted (its files go on another
            // thread): the storage gets the space back while the app runs
            container.offline.delete("koeln")
            withTimeout(30_000) { container.offline.installed.first { it.isEmpty() } }
            withTimeout(30_000) { while (mapped() > 0) kotlinx.coroutines.delay(100) }
            assertFalse(container.offline.routingFile(region).exists())
        }
    }
}
