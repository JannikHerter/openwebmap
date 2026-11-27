package org.openwebmap.app

import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.graphics.PointF
import android.graphics.Rect
import android.media.ImageReader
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
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.map.MePuck
import java.io.File
import java.util.concurrent.CountDownLatch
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
        override fun onMapReady() = ready.countDown()
        override fun onAreaChanged(width: Int, height: Int, area: Rect) {
            size = width to height
            this.area = area
        }
        override fun onMovedByUser() = Unit
        override fun onZoomedByUser(delta: Double, focus: PointF?) = Unit
    }

    /**
     * Waits until the reader has a frame that shows our own drawing where it belongs: the
     * destination marker and the position arrow in the middle of the area the templates
     * leave free (several colours there; a blank or one-coloured frame is not a map). They
     * need no server, only the style. The frame is kept as a picture with the test's other
     * output (Gradle copies it to build/outputs/connected_android_test_additional_output).
     */
    private fun drewTheMap(reader: ImageReader, timeoutMs: Long, name: String, centerX: Int, centerY: Int): Boolean {
        val end = System.currentTimeMillis() + timeoutMs
        var seenAt = 0L
        var last: Bitmap? = null
        while (System.currentTimeMillis() < end) {
            // a map at rest draws no new frames: the newest one seen is what the screen shows
            reader.acquireLatestImage()?.use { image -> last = bitmap(image) }
            val frame = last
            if (frame != null) {
                val colours = HashSet<Int>()
                for (y in centerY - 24..centerY + 24 step 2) for (x in centerX - 24..centerX + 24 step 2) colours += frame.getPixel(x, y)
                if (colours.size >= 3) {
                    // a moment more, so tiles from a running stack make it into the picture
                    if (seenAt == 0L) seenAt = System.currentTimeMillis()
                    if (System.currentTimeMillis() - seenAt >= 4_000) {
                        save(frame, name)
                        return true
                    }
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
        instrumentation.runOnMainSync { app.containerOverride = AppContainer(app) }
        val reader = ImageReader.newInstance(800, 480, PixelFormat.RGBA_8888, 2)
        val listener = Listener()
        lateinit var renderer: SurfaceMapRenderer
        instrumentation.runOnMainSync {
            renderer = SurfaceMapRenderer(app)
            renderer.listener = listener
            renderer.onSurfaceAvailable(SurfaceContainer(reader.surface, 800, 480, 160))
        }
        assertTrue("the map never became ready", listener.ready.await(20, TimeUnit.SECONDS))
        instrumentation.runOnMainSync {
            renderer.setStyle(dark = false, serverUrl = app.container.settings.serverUrl, language = "en")
            renderer.onVisibleAreaChanged(Rect(300, 0, 800, 480))
            renderer.setPadding(300, 0, 0, 0)
            renderer.setMe(MePuck(COLOGNE, null, 90.0))
            renderer.setMarkers(listOf(Place(id = "x", name = "x", lngLat = COLOGNE) to "destination"))
            renderer.follow(COLOGNE, 0.0, 15.0, 45.0, animate = false)
        }
        // 300 px of the 800 are taken by a template: the camera aims at the middle of the rest
        assertTrue("marker and arrow are not where the free area's middle is", drewTheMap(reader, 40_000, "car-map-light", 550, 240))
        assertEquals(800 to 480, listener.size)
        assertEquals(Rect(300, 0, 800, 480), listener.area)

        // the host resizes the screen: a new surface without the old one being taken back
        val larger = ImageReader.newInstance(1280, 720, PixelFormat.RGBA_8888, 2)
        listener.ready = CountDownLatch(1)
        instrumentation.runOnMainSync { renderer.onSurfaceAvailable(SurfaceContainer(larger.surface, 1280, 720, 240)) }
        assertTrue("no map on the new surface", listener.ready.await(20, TimeUnit.SECONDS))
        instrumentation.runOnMainSync {
            renderer.setStyle(dark = true, serverUrl = app.container.settings.serverUrl, language = "de")
            renderer.setMe(MePuck(COLOGNE, null, 90.0))
            renderer.follow(COLOGNE, 0.0, 15.0, 0.0, animate = false)
        }
        assertTrue("nothing of ours was drawn into the new surface", drewTheMap(larger, 40_000, "car-map-dark", 640, 360))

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
        app.containerOverride = null
    }
}
