package org.openwebmap.app

import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.PointF
import android.graphics.Rect
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.car.app.SurfaceContainer
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.car.CarMapRenderer
import org.openwebmap.app.car.SurfaceMapRenderer
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.encodeRegions
import org.openwebmap.app.map.MePuck
import org.openwebmap.app.map.NavigationIcon
import org.openwebmap.app.map.RideView
import java.io.File
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * The car screen's map without a car: Android Auto hands the app a bare `Surface`, and the app
 * draws its map into it through a virtual display. Here the surface is an image reader, so the
 * test can look at what was drawn. Runs on any phone or emulator; no head unit needed.
 */
@RunWith(AndroidJUnit4::class)
class CarMapSurfaceTest {
    private val app: OwmApp get() = ApplicationProvider.getApplicationContext()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

    private class Listener : CarMapRenderer.Listener {
        var ready = CountDownLatch(1)
        var area: Rect? = null
        var size: Pair<Int, Int>? = null
        /** Every view the camera came to rest at, with its zoom. */
        val views = LinkedBlockingQueue<Pair<BBox, Double>>()
        override fun onMapReady() = ready.countDown()
        override fun onAreaChanged(width: Int, height: Int, area: Rect) {
            size = width to height
            this.area = area
        }
        override fun onMovedByUser() = Unit
        override fun onZoomedByUser(delta: Double, focus: PointF?) = Unit
        override fun onViewChanged(bounds: BBox, zoom: Double) {
            views += bounds to zoom
        }
    }

    private fun showsLabel(frame: Bitmap, x: Int, y: Int): Boolean {
        val colours = HashSet<Int>()
        for (dy in -24..24 step 2) for (dx in -24..24 step 2) colours += frame.getPixel(x + dx, y + dy)
        return colours.size >= 3
    }

    private fun showsCar(frame: Bitmap, x: Int, y: Int, density: Float): Boolean {
        // Driving east: the blue bonnet is on the right, the two red tail lights on the
        // left. Sample in car-display dp so a marker scaled to the phone cannot pass.
        fun pixel(dx: Int, dy: Int) = frame.getPixel(x + (dx * density).toInt(), y + (dy * density).toInt())
        val bonnet = pixel(14, 0)
        if (Color.blue(bonnet) - Color.red(bonnet) < 80) return false
        return listOf(-1, 1).all { side ->
            (16..19).any { dx ->
                (6..9).any { dy ->
                    val light = pixel(-dx, side * dy)
                    Color.red(light) - Color.blue(light) > 90
                }
            }
        }
    }

    /**
     * Waits until the reader has a frame that shows our own drawing where it belongs: the
     * marker and car icon in the middle of the area the templates leave free, or
     * the letters of the missing-map label below (several colours against a plain map). They
     * need no server, only the style. The frame is kept as a picture with the test's other
     * output (Gradle copies it to build/outputs/connected_android_test_additional_output).
     */
    private fun drewTheMap(reader: ImageReader, timeoutMs: Long, name: String, visible: (Bitmap) -> Boolean): Boolean {
        val end = System.currentTimeMillis() + timeoutMs
        var seenAt = 0L
        var last: Bitmap? = null
        while (System.currentTimeMillis() < end) {
            // a map at rest draws no new frames: the newest one seen is what the screen shows
            reader.acquireLatestImage()?.use { image -> last = bitmap(image) }
            val frame = last
            if (frame != null && visible(frame)) {
                // a moment more, so tiles from a running stack make it into the picture
                if (seenAt == 0L) seenAt = System.currentTimeMillis()
                if (System.currentTimeMillis() - seenAt >= 4_000) {
                    save(frame, name)
                    return true
                }
            }
            Thread.sleep(200)
        }
        // what was there instead, for whoever looks into the failure
        last?.let { save(it, "$name-failed") }
        return false
    }

    private fun bitmap(image: android.media.Image): Bitmap {
        val plane = image.planes[0]
        val bitmap = Bitmap.createBitmap(plane.rowStride / plane.pixelStride, image.height, Bitmap.Config.ARGB_8888)
        plane.buffer.rewind()
        bitmap.copyPixelsFromBuffer(plane.buffer)
        return bitmap
    }

    private fun save(bitmap: Bitmap, name: String) {
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        runCatching {
            File(dir).mkdirs()
            File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }

    @Test
    fun theMapIsDrawnIntoTheSurfaceTheHostHandsOver() {
        // the map only asks the configured server (and another test may have set another one)
        app.getSharedPreferences("settings", 0).edit().clear().commit()
        // An offline region far away. As in OfflineMapChangesTest the files stand in for
        // downloads. There are deliberately no tiles to draw at the test position.
        val region = OfflineRegion("tuebingen", "Tübingen", listOf(8.95, 48.45, 9.15, 48.6), 5, 7, "20261202T095029Z")
        val dir = File(app.cacheDir, "car-map-region").apply { mkdirs() }
        File(dir, "${region.files}.pmtiles").writeText("map!!")
        File(dir, "${region.files}.routing.tar").writeText("routing")
        File(dir, "installed.json").writeText(encodeRegions(listOf(region)))
        instrumentation.runOnMainSync {
            app.containerOverride = AppContainer(app, locationOverride = FakeLocation(COLOGNE), onlineOverride = true, offlineDirOverride = dir)
        }
        val reader = ImageReader.newInstance(800, 480, PixelFormat.RGBA_8888, 2)
        val listener = Listener()
        lateinit var renderer: SurfaceMapRenderer
        instrumentation.runOnMainSync {
            val german = Configuration(app.resources.configuration).apply { setLocale(Locale.GERMAN) }
            renderer = SurfaceMapRenderer(app.createConfigurationContext(german))
            renderer.listener = listener
            renderer.onSurfaceAvailable(SurfaceContainer(reader.surface, 800, 480, 160))
        }
        assertTrue("the map never became ready", listener.ready.await(20, TimeUnit.SECONDS))
        instrumentation.runOnMainSync {
            renderer.setStyle(dark = false, serverUrl = app.container.settings.serverUrl, language = "en")
            renderer.onVisibleAreaChanged(Rect(300, 0, 800, 480))
            renderer.setPadding(300, 0, 0, 0)
            renderer.setMe(MePuck(COLOGNE, null, 90.0, icon = NavigationIcon.CAR))
            renderer.setMarkers(listOf(Place(id = "x", name = "x", lngLat = COLOGNE) to "destination"))
            renderer.follow(COLOGNE, 0.0, 15.0, 45.0, animate = false)
        }
        // 300 px of the 800 are taken by a template: the camera aims at the middle of the rest
        assertTrue("no car in the free area's middle", drewTheMap(reader, 40_000, "car-map-light") { showsCar(it, 550, 240, 1f) })
        assertEquals(800 to 480, listener.size)
        assertEquals(Rect(300, 0, 800, 480), listener.area)

        // Offline mode with a connection, during guidance. The route and car stay
        // visible, with an explanation at the bottom of the area beside the turn card.
        instrumentation.runOnMainSync {
            app.container.settings.update { it.copy(offline = true) }
            val shape = listOf(COLOGNE, LngLat(6.9583, 50.942), LngLat(6.96, 50.942), LngLat(6.96, 50.95))
            renderer.setMarkers(emptyList())
            val route = Route("test", TravelMode.CAR, shape = shape, maneuvers = emptyList(), lengthM = 1100.0, timeS = 100.0)
            renderer.setRoutes(listOf(route), 0)
            renderer.setMe(MePuck(COLOGNE, null, 0.0, icon = NavigationIcon.CAR))
            renderer.setStyle(false, app.container.settings.serverUrl, "de", app.container.offlineMapHere())
        }
        assertTrue("missing explanation beside the turn card", drewTheMap(reader, 40_000, "car-map-gap-guidance") { showsLabel(it, 550, 450) })

        // the host resizes the screen: a new surface without the old one being taken back
        val larger = ImageReader.newInstance(1280, 720, PixelFormat.RGBA_8888, 2)
        listener.ready = CountDownLatch(1)
        instrumentation.runOnMainSync { renderer.onSurfaceAvailable(SurfaceContainer(larger.surface, 1280, 720, 240)) }
        assertTrue("no map on the new surface", listener.ready.await(20, TimeUnit.SECONDS))
        instrumentation.runOnMainSync {
            renderer.setStyle(dark = true, serverUrl = app.container.settings.serverUrl, language = "de")
            renderer.setMe(MePuck(COLOGNE, null, 90.0, icon = NavigationIcon.CAR))
            // During guidance this is a view in the car display's density, not a symbol on a tile.
            val east = RideView(COLOGNE, 90.0, true, 15.0, 0.0, null, SystemClock.uptimeMillis(), 0.0, 90.0)
            renderer.ride(east, emptyList(), animate = false)
        }
        assertTrue("no car on the new surface", drewTheMap(larger, 40_000, "car-map-dark") { showsCar(it, 640, 360, 1.5f) })

        // Browsing, now on the larger night map without a turn card.
        instrumentation.runOnMainSync {
            renderer.stopFollowing()
            renderer.setStyle(true, app.container.settings.serverUrl, "de", app.container.offlineMapHere())
        }
        assertTrue("missing explanation while browsing", drewTheMap(larger, 40_000, "car-map-gap-browse") { showsLabel(it, 640, 675) })

        // the app leaves the car's screen, then the session ends: nothing may crash or leak
        instrumentation.runOnMainSync {
            renderer.onSurfaceDestroyed(SurfaceContainer(larger.surface, 1280, 720, 240))
            // every surface handed over was released by the renderer (SurfaceCallback's contract)
            assertFalse(reader.surface.isValid)
            assertFalse(larger.surface.isValid)
            renderer.onScroll(10f, 10f)
            renderer.setMe(null)
            renderer.destroy()
        }
        reader.close()
        larger.close()
        app.container.settings.update { it.copy(offline = false) }
        app.containerOverride = null
    }

    /**
     * The host sends the driver's drags and flings as distances, no touches: the traffic of the
     * place the map was dragged to is asked for when the camera is said to rest there.
     */
    @Test
    fun aPanIsFollowedByTheViewItEndsAt() {
        app.getSharedPreferences("settings", 0).edit().clear().commit()
        instrumentation.runOnMainSync {
            app.containerOverride = AppContainer(app, locationOverride = FakeLocation(COLOGNE), onlineOverride = true)
        }
        // no whole number of dp wide (853.3): MapLibre rounds, which must not add up over a drag
        val width = 1280
        val reader = ImageReader.newInstance(width, 720, PixelFormat.RGBA_8888, 2)
        // nobody looks at the frames here: make room for the next one
        reader.setOnImageAvailableListener({ it.acquireLatestImage()?.close() }, Handler(Looper.getMainLooper()))
        val listener = Listener()
        lateinit var renderer: SurfaceMapRenderer
        instrumentation.runOnMainSync {
            renderer = SurfaceMapRenderer(app)
            renderer.listener = listener
            renderer.onSurfaceAvailable(SurfaceContainer(reader.surface, width, 720, 240))
        }
        assertTrue("the map never became ready", listener.ready.await(20, TimeUnit.SECONDS))

        /** The next view the camera rests at after `act`; the ones before it don't count. */
        fun viewAfter(what: String, act: () -> Unit): BBox {
            instrumentation.runOnMainSync {
                listener.views.clear()
                act()
            }
            val (bounds, zoom) = checkNotNull(listener.views.poll(20, TimeUnit.SECONDS)) { "no view reported after $what" }
            assertEquals("zoom after $what", 15.0, zoom, 1e-6)
            return bounds
        }
        val start = viewAfter("the first position") {
            renderer.setStyle(dark = false, serverUrl = app.container.settings.serverUrl, language = "en")
            renderer.setPadding(300, 0, 0, 0)
            renderer.follow(COLOGNE, 0.0, 15.0, 0.0, animate = false)
        }
        val pixel = (start.east - start.west) / width

        // a finger going left, in the small steps the host sends: the map shows what is east
        val dragged = viewAfter("a drag") { repeat(40) { renderer.onScroll(3f, 0f) } }
        assertEquals(start.west + 120 * pixel, dragged.west, pixel)
        assertEquals(start.north, dragged.north, pixel)
        // it glides on for a quarter of a second's distance
        val flung = viewAfter("a fling") { renderer.onFling(-800f, 0f) }
        assertEquals(dragged.west + 200 * pixel, flung.west, pixel)
        assertEquals(start.north, flung.north, pixel)

        // the tilted map of a trip, thrown down hard: on towards the horizon, not past it and back
        val tilted = viewAfter("tilting") { renderer.follow(COLOGNE, 0.0, 15.0, 50.0, animate = false) }
        val ahead = viewAfter("a hard fling") { renderer.onFling(0f, 8_000f) }
        assertTrue("$ahead isn't north of $tilted", ahead.south > tilted.south && ahead.north > tilted.north)

        instrumentation.runOnMainSync {
            renderer.destroy()
            // here, where the listener runs: closed from the test's thread while the listener
            // closes a frame, that frame's close() throws and takes the process down
            reader.close()
        }
        app.containerOverride = null
    }
}
