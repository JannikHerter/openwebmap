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
     * Waits until the reader has a frame with something opaque in its middle. The frame is kept
     * as a picture with the test's other output (Gradle copies it to
     * build/outputs/connected_android_test_additional_output), to look at what a car would show.
     */
    private fun drewSomething(reader: ImageReader, timeoutMs: Long, name: String): Boolean {
        val end = System.currentTimeMillis() + timeoutMs
        var drawn = false
        while (System.currentTimeMillis() < end) {
            reader.acquireLatestImage()?.use { image ->
                val plane = image.planes[0]
                val at = (image.height / 2) * plane.rowStride + (image.width / 2) * plane.pixelStride
                val alpha = plane.buffer.get(at + 3).toInt() and 0xff
                if (alpha == 255) {
                    // a moment more, so tiles from a running stack make it into the picture
                    if (!drawn) {
                        drawn = true
                        Thread.sleep(4_000)
                        return@use
                    }
                    save(image, name)
                    return true
                }
            }
            Thread.sleep(200)
        }
        return drawn
    }

    private fun save(image: android.media.Image, name: String) {
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        val plane = image.planes[0]
        val bitmap = Bitmap.createBitmap(plane.rowStride / plane.pixelStride, image.height, Bitmap.Config.ARGB_8888)
        plane.buffer.rewind()
        bitmap.copyPixelsFromBuffer(plane.buffer)
        runCatching {
            File(dir).mkdirs()
            File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }

    @Test
    fun theMapIsDrawnIntoTheSurfaceTheHostHandsOver() {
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
            renderer.setStyle(dark = false, serverUrl = "http://localhost:8080", language = "en")
            renderer.onVisibleAreaChanged(Rect(300, 0, 800, 480))
            renderer.setPadding(300, 0, 0, 0)
            renderer.setMe(MePuck(COLOGNE, null, 90.0))
            renderer.setMarkers(listOf(Place(id = "x", name = "x", lngLat = COLOGNE) to "destination"))
            renderer.follow(COLOGNE, 0.0, 15.0, 45.0, animate = false)
        }
        assertTrue("nothing was drawn into the surface", drewSomething(reader, 30_000, "car-map-light"))
        assertEquals(800 to 480, listener.size)
        assertEquals(Rect(300, 0, 800, 480), listener.area)

        // the host resizes the screen: a new surface without the old one being taken back
        val larger = ImageReader.newInstance(1280, 720, PixelFormat.RGBA_8888, 2)
        listener.ready = CountDownLatch(1)
        instrumentation.runOnMainSync { renderer.onSurfaceAvailable(SurfaceContainer(larger.surface, 1280, 720, 240)) }
        assertTrue("no map on the new surface", listener.ready.await(20, TimeUnit.SECONDS))
        instrumentation.runOnMainSync { renderer.setStyle(dark = true, serverUrl = "http://localhost:8080", language = "de") }
        assertTrue("nothing was drawn into the new surface", drewSomething(larger, 30_000, "car-map-dark"))

        // the app leaves the car's screen, then the session ends: nothing may crash or leak
        instrumentation.runOnMainSync {
            renderer.onSurfaceDestroyed(SurfaceContainer(larger.surface, 1280, 720, 240))
            renderer.onScroll(10f, 10f)
            renderer.setMe(null)
            renderer.destroy()
        }
        reader.close()
        larger.close()
    }
}
