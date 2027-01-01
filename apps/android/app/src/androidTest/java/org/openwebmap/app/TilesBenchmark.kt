package org.openwebmap.app

import android.graphics.Bitmap
import android.graphics.RectF
import android.os.Process
import android.util.Log
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.offline.OfflineManager
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.data.ThemeChoice
import java.io.File

/**
 * Opt-in: how long a server's tiles take to become a map, with nothing in the cache. Start it once per server
 * and round (`-e owmTiles http://localhost:<port>`), each in a new process: the first archive's header stays in
 * memory until the app ends. The views are in Georgia: the server needs the region of
 * engine/tools/tile-serve's measurements.
 */
@RunWith(AndroidJUnit4::class)
class TilesBenchmark {
    private val app: OwmApp get() = ApplicationProvider.getApplicationContext()

    @Test
    fun views() {
        val arguments = InstrumentationRegistry.getArguments()
        val server = arguments.getString("owmTiles").orEmpty()
        assumeTrue("needs -e owmTiles <server>", server.isNotEmpty())
        val terrain = arguments.getString("owmTerrain") != "false"
        runBlocking {
            val (container, before) = withContext(Dispatchers.Main) { prepare(server, terrain) }
            try {
                // (the start after the first: the app knows what its server has)
                container.region.refresh()
                val start = Point()
                ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                    lateinit var activity: MainActivity
                    scenario.onActivity { activity = it }
                    withContext(Dispatchers.Main) { withTimeout(120_000) { measure(activity, start) } }
                }
            } finally {
                withContext(Dispatchers.Main) {
                    container.settings.update { before }
                    container.scope.cancel()
                    app.containerOverride = null
                }
            }
        }
    }

    private suspend fun prepare(server: String, terrain: Boolean): Pair<AppContainer, Prefs> {
        val container = AppContainer(app, locationOverride = FakeLocation(START), onlineOverride = true, offlineDirOverride = File(app.cacheDir, "bench-regions"))
        val before = container.settings.prefs.value
        container.askForNotifications = false
        app.containerOverride = container
        container.settings.update {
            it.copy(
                serverUrl = server, camera = Triple(START.lon, START.lat, 13.0), theme = ThemeChoice.LIGHT,
                layers = MapLayers(terrain = terrain, contours = terrain),
            )
        }
        emptyCache()
        return container to before
    }

    /** A moment, and what the process had used of the processor by then. */
    private class Point {
        private val time = System.nanoTime()
        private val cpu = Process.getElapsedCpuTime()

        fun report(view: String, map: MapLibreMap, rect: RectF) {
            val ms = (System.nanoTime() - time) / 1_000_000
            val used = Process.getElapsedCpuTime() - cpu
            val seen = map.queryRenderedFeatures(rect).size
            Log.i("OwmBench", "OWM_TILES $view $ms $used $seen")
            check(seen > 20) { "$view: only $seen features" }
        }
    }

    private suspend fun measure(activity: MainActivity, start: Point) {
        val view = mapView(activity)
        val ready = CompletableDeferred<MapLibreMap>()
        view.getMapAsync { ready.complete(it) }
        val map = ready.await()
        while (map.style?.getLayer("owm-route") == null) frame()
        settled(view) { map.triggerRepaint() }
        val rect = RectF(0f, 0f, view.width.toFloat(), view.height.toFloat())
        start.report("first", map, rect)
        picture("first")
        for ((name, lon, lat, zoom) in VIEWS) {
            val before = Point()
            jump(view, map) { map.moveCamera(CameraUpdateFactory.newLatLngZoom(LatLng(lat, lon), zoom)) }
            before.report(name, map, rect)
            picture(name)
        }
    }

    /** With `-e owmPictures true`: the screen, in the app's files. */
    private suspend fun picture(view: String) {
        if (InstrumentationRegistry.getArguments().getString("owmPictures") != "true") return
        withContext(Dispatchers.IO) {
            val screen = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            File(app.filesDir, "$view.png").outputStream().use { screen.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }

    private suspend fun emptyCache() {
        val done = CompletableDeferred<Unit>()
        MapLibre.getInstance(app)
        OfflineManager.getInstance(app).clearAmbientCache(
            object : OfflineManager.FileSourceCallback {
                override fun onSuccess() {
                    done.complete(Unit)
                }

                override fun onError(message: String) {
                    done.completeExceptionally(IllegalStateException(message))
                }
            },
        )
        done.await()
    }

    private data class View(val name: String, val lon: Double, val lat: Double, val zoom: Double)

    private companion object {
        /** Borjomi, a town in a gorge. */
        val START = org.openwebmap.app.core.geo.LngLat(43.386, 41.843)

        /** A town on a slope, mountains, a street, the country from above, and back down somewhere else. */
        val VIEWS = listOf(
            View("akhaltsikhe-z14", 42.986, 41.640, 14.0),
            View("mountains-z12", 42.800, 41.850, 12.0),
            View("street-z16", 42.992, 41.643, 16.0),
            View("region-z9", 42.900, 41.500, 9.0),
            View("vardzia-z13", 43.284, 41.381, 13.0),
        )
    }
}
