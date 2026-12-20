package org.openwebmap.app

import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.graphics.PointF
import android.graphics.Rect
import android.graphics.RectF
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import androidx.car.app.SurfaceContainer
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.openwebmap.app.car.CarMapRenderer
import org.openwebmap.app.car.SurfaceMapRenderer
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.map.TrafficFeed
import org.openwebmap.app.ui.AppViewModel
import org.openwebmap.app.ui.Load
import org.openwebmap.app.ui.RouteLoad
import java.io.File

/**
 * Opt-in. Use a test emulator with the local gateway's tiles, see docs/android.md.
 * Real frame clock and MapLibre renderer. The same recorded gateway responses and positions
 * every time. Never include a timeout, a blank map or a failed search as a fast sample.
 */
@RunWith(AndroidJUnit4::class)
class PerformanceBenchmark {
    private val app: OwmApp get() = ApplicationProvider.getApplicationContext()
    private val testContext get() = InstrumentationRegistry.getInstrumentation().context
    private var round = 0

    private fun report(metric: String, ms: Double) {
        check(ms.isFinite() && ms > 0) { "$metric $ms" }
        Log.i("OwmBench", "OWM_PERF $round $metric $ms")
    }

    private fun ms(start: Long) = (System.nanoTime() - start) / 1e6

    @Test
    fun mapRanges() {
        runBlocking {
            val tape = ArchiveTape()
            val container = withContext(Dispatchers.Main) {
                AppContainer(
                    app, httpOverride = FakeHttp(testContext), locationOverride = FakeLocation(COLOGNE),
                    onlineOverride = true, offlineDirOverride = File(app.cacheDir, "range-trials"),
                ).also {
                    it.askForNotifications = false
                    app.containerOverride = it
                }
            }
            try {
                for (scene in listOf("app", "auto")) {
                    val target = tape.detailOffset(if (scene == "app") 13 else 15)
                    for (n in 0..12) {
                        for (after in if (n % 2 == 0) listOf(false, true) else listOf(true, false)) {
                            val label = "$n-$scene-" + if (after) "after" else "before"
                            val trial = tape.Trial(label, 120L, target)
                            val server = "http://localhost:8080/$label"
                            withContext(Dispatchers.Main) {
                                container.settings.update {
                                    it.copy(serverUrl = server, camera = Triple(COLOGNE.lon, COLOGNE.lat, 13.0), theme = ThemeChoice.LIGHT)
                                }
                                trial.install(container, after)
                            }
                            for (stage in listOf("cold", "warm")) {
                                val initial = tape.blocks
                                trial.reset()
                                val measure: suspend (MapView, Long) -> Unit = { view, start ->
                                    val ready = CompletableDeferred<MapLibreMap>()
                                    view.getMapAsync { ready.complete(it) }
                                    val map = ready.await()
                                    val samples = ArrayList<Pair<Long, List<Int>>>()
                                    fun nearbyRoads(): List<Int> {
                                        val p = map.projection.toScreenLocation(LatLng(COLOGNE.lat, COLOGNE.lon))
                                        val r = minOf(view.width, view.height) * 0.14f
                                        val area = RectF(p.x - r, p.y - r, p.x + r, p.y + r)
                                        return map.queryRenderedFeatures(area, "roads_minor", "roads_major", "roads_highway")
                                            .map { it.geometry().hashCode() }.sorted()
                                    }
                                    val frames = MapView.OnDidFinishRenderingFrameWithStatsListener { full, _ ->
                                        val now = System.nanoTime()
                                        if (full) trial.fullFrame()
                                        if ((stage == "warm" || trial.hasDetail()) && map.style != null) {
                                            samples += now to nearbyRoads()
                                        }
                                    }
                                    view.addOnDidFinishRenderingFrameListener(frames)
                                    while (map.style?.getLayer("owm-route") == null) {
                                        tape.checkOk()
                                        frame()
                                    }
                                    settled(view) { map.triggerRepaint() }
                                    suspend fun record(name: String, from: Long) {
                                        val end = System.nanoTime()
                                        view.removeOnDidFinishRenderingFrameListener(frames)
                                        tape.checkOk()
                                        val nearby = nearbyRoads()
                                        val same = samples.firstOrNull { it.second.isNotEmpty() && it.second == nearby }
                                        trial.visible(stage, from, same?.first, nearby.size, nearby.hashCode(), samples.size)
                                        val rect = RectF(0f, 0f, view.width.toFloat(), view.height.toFloat())
                                        val style = checkNotNull(map.style)
                                        val signs = style.layers.map { it.id }.filter { it.startsWith("roads_shields") }
                                        check(style.getSource("owm-shields") != null && signs.isNotEmpty())
                                        val signCount = map.queryRenderedFeatures(rect, *signs.toTypedArray()).size
                                        val roads = map.queryRenderedFeatures(rect, "roads_minor", "roads_major", "roads_highway")
                                        val fingerprint = roads.map { it.geometry()?.toJson().hashCode() }.sorted().hashCode()
                                        val poi = map.queryRenderedFeatures(rect, "pois").size
                                        val buildings = map.queryRenderedFeatures(rect, "buildings").size
                                        trial.report(name, end, from, "${roads.size} $signCount $fingerprint $poi $buildings ${map.cameraPosition.zoom}", initial)
                                        check(roads.isNotEmpty() && signCount > 0)
                                        if (n == 12 && name == "warm") {
                                            val next = CompletableDeferred<Bitmap>()
                                            map.snapshot { next.complete(it) }
                                            map.triggerRepaint()
                                            val image = withTimeoutOrNull(10_000) { next.await() }
                                            if (image != null) withContext(Dispatchers.IO) { tape.snapshot("$label-$name", image) }
                                        }
                                    }
                                    record(stage, start)
                                }
                                if (scene == "app") {
                                    val start = System.nanoTime()
                                    ActivityScenario.launch(MainActivity::class.java).use { activity ->
                                        lateinit var main: MainActivity
                                        activity.onActivity { main = it }
                                        withContext(Dispatchers.Main) {
                                            withTimeout(60_000) { measure(mapView(main), start) }
                                        }
                                    }
                                } else withContext(Dispatchers.Main) {
                                    val reader = ImageReader.newInstance(800, 480, PixelFormat.RGBA_8888, 3)
                                    reader.setOnImageAvailableListener({ it.acquireLatestImage()?.close() }, Handler(Looper.getMainLooper()))
                                    val ready = CompletableDeferred<Unit>()
                                    val car = SurfaceMapRenderer(app)
                                    car.listener = object : CarMapRenderer.Listener {
                                        override fun onMapReady() { ready.complete(Unit) }
                                        override fun onAreaChanged(width: Int, height: Int, area: Rect) {}
                                        override fun onMovedByUser() {}
                                        override fun onZoomedByUser(delta: Double, focus: PointF?) {}
                                    }
                                    try {
                                        withTimeout(60_000) {
                                            val start = System.nanoTime()
                                            car.onSurfaceAvailable(SurfaceContainer(reader.surface, 800, 480, 160))
                                            ready.await()
                                            car.setStyle(false, server, "en")
                                            car.onVisibleAreaChanged(Rect(300, 0, 800, 480))
                                            car.setPadding(300, 0, 0, 0)
                                            car.follow(COLOGNE, 0.0, 15.0, 45.0, false)
                                            measure(car.timedView, start)
                                        }
                                    } finally {
                                        car.destroy()
                                        reader.setOnImageAvailableListener(null, null)
                                        reader.close()
                                    }
                                }
                                trial.drain()
                            }
                        }
                    }
                }
                tape.log("DONE ${tape.blocks} static ranges downloaded once")
            } finally {
                withContext(Dispatchers.Main) {
                    container.scope.cancel()
                    app.containerOverride = null
                }
            }
        }
    }

    @Test
    fun replay() {
        val runs = InstrumentationRegistry.getArguments().getString("owmBench")?.toIntOrNull() ?: 0
        assumeTrue("run with connected-test.sh <serial> bench", runs > 0)
        runBlocking {
            // As in AppFlowTest, isolate the run from the emulator's real position and regions.
            val container = withContext(Dispatchers.Main) {
                AppContainer(
                    app, httpOverride = FakeHttp(testContext), locationOverride = FakeLocation(COLOGNE),
                    onlineOverride = true, offlineDirOverride = File(app.cacheDir, "bench-regions"),
                ).also {
                    it.askForNotifications = false
                    app.containerOverride = it
                }
            }
            try {
                for (i in 0..runs) {
                    round = i // 0 warms up the app, map tiles and shaders
                    withContext(Dispatchers.Main) {
                        container.settings.update {
                            it.copy(camera = Triple(COLOGNE.lon, COLOGNE.lat, 13.0), theme = ThemeChoice.LIGHT)
                        }
                    }
                    val start = System.nanoTime()
                    ActivityScenario.launch(MainActivity::class.java).use { activity ->
                        lateinit var main: MainActivity
                        activity.onActivity { main = it }
                        withContext(Dispatchers.Main) {
                            withTimeout(60_000) {
                                val view = mapView(main)
                                val ready = CompletableDeferred<MapLibreMap>()
                                view.getMapAsync { ready.complete(it) }
                                val map = ready.await()
                                // Wait for the app's style, including overlays, and then the base tiles.
                                while (map.style?.getLayer("owm-route") == null) frame()
                                settled(view) { map.triggerRepaint() }
                                report("loading.map", ms(start))
                                checkMap(map, view)
                                motions(map, view)
                            }
                            withTimeout(15_000) {
                                traffic()
                                actions(ViewModelProvider(main)[AppViewModel::class.java])
                            }
                        }
                    }
                    withContext(Dispatchers.Main) {
                        offlineSearchBench(::report)
                        navigationBench(container, ::report)
                    }
                }
            } finally {
                withContext(Dispatchers.Main) {
                    container.scope.cancel()
                    app.containerOverride = null
                }
            }
        }
    }

    /** Resume on Main after the next frame callback. The panel may still be drawing. */
    private suspend fun frame() {
        val next = CompletableDeferred<Unit>()
        Choreographer.getInstance().postFrameCallback { next.complete(Unit) }
        next.await()
    }

    private suspend fun mapView(activity: MainActivity): MapView {
        fun find(v: View): MapView? = when (v) {
            is MapView -> v
            is ViewGroup -> (0 until v.childCount).firstNotNullOfOrNull { find(v.getChildAt(it)) }
            else -> null
        }
        while (true) {
            find(activity.window.decorView)?.let { return it }
            frame()
        }
    }

    private fun checkMap(map: MapLibreMap, view: MapView) {
        val rect = RectF(0f, 0f, view.width.toFloat(), view.height.toFloat())
        val style = checkNotNull(map.style)
        val shields = style.layers.map { it.id }.filter { it.startsWith("roads_shields") }
        check(shields.isNotEmpty())
        val signs = map.queryRenderedFeatures(rect, *shields.toTypedArray()).size
        val roads = map.queryRenderedFeatures(rect, "roads_minor", "roads_major", "roads_highway").size
        val tiled = style.getSource("owm-shields") != null
        Log.i("OwmBench", "Köln z13: $roads roads, $signs shields (tiled=$tiled)")
        check(roads > 0 && signs > 0) { "No roads or shields. Check the gateway's map archives." }
    }

    /** OnDidBecomeIdle covers MapLibre's SurfaceView, including work after the camera stopped. */
    private suspend fun settled(view: MapView, move: () -> Unit) {
        val done = CompletableDeferred<Unit>()
        val idle = MapView.OnDidBecomeIdleListener { done.complete(Unit) }
        view.addOnDidBecomeIdleListener(idle)
        try {
            move()
            done.await()
        } finally {
            view.removeOnDidBecomeIdleListener(idle)
        }
    }

    /**
     * The animator and the native renderer finish separately. Wait for a fully
     * rendered frame at the end of the animation before timing the return.
     */
    private suspend fun finishMotion(view: MapView, map: MapLibreMap) {
        frame()
        val painted = CompletableDeferred<Unit>()
        val listener = MapView.OnDidFinishRenderingFrameWithStatsListener { full, _ ->
            if (full) painted.complete(Unit)
        }
        view.addOnDidFinishRenderingFrameListener(listener)
        try {
            map.triggerRepaint()
            painted.await()
        } finally {
            view.removeOnDidFinishRenderingFrameListener(listener)
        }
        frame()
    }

    /**
     * Native idle callbacks carry no camera position. A callback for the view
     * before the jump can still be in flight, even after a fully drawn frame.
     * Pass through the render queue and the UI frame queue after changing the
     * camera. Only then ask for a repaint and accept an idle notification.
     */
    private suspend fun jump(view: MapView, map: MapLibreMap, move: () -> Unit) {
        move()
        val drained = CompletableDeferred<Unit>()
        view.queueEvent { drained.complete(Unit) }
        drained.await()
        frame()
        settled(view) { map.triggerRepaint() }
    }

    private suspend fun motions(map: MapLibreMap, view: MapView) {
        fun camera(lon: Double, zoom: Double, tilt: Double = 0.0) = CameraUpdateFactory.newCameraPosition(
            CameraPosition.Builder().target(LatLng(COLOGNE.lat, lon)).zoom(zoom).tilt(tilt).bearing(0.0).build(),
        )
        // Fixed-duration camera motion. Compare actual frame spacing while moving, and separately
        // time a direct move until the renderer finishes the new viewport (no animation duration).
        suspend fun motion(name: String, lon: Double, zoom: Double, tilt: Double = 0.0) {
            val times = ArrayList<Long>()
            val finish = CompletableDeferred<Unit>()
            val listener = MapView.OnDidFinishRenderingFrameWithStatsListener { _, _ ->
                if (!finish.isCompleted) times += System.nanoTime()
            }
            view.addOnDidFinishRenderingFrameListener(listener)
            try {
                settled(view) {
                    map.easeCamera(camera(lon, zoom, tilt), 1200, false, object : MapLibreMap.CancelableCallback {
                        override fun onFinish() { finish.complete(Unit) }
                        override fun onCancel() { finish.completeExceptionally(IllegalStateException("Cancelled $name")) }
                    })
                }
                finish.await()
            } finally {
                view.removeOnDidFinishRenderingFrameListener(listener)
            }
            check(times.size >= 3) { "Too few $name frames" }
            val gaps = times.zipWithNext { a, b -> (b - a) / 1e6 }.sorted()
            report("$name.frame", gaps.average())
            report("diagnostic.$name-p95", gaps[gaps.size * 95 / 100])
        }

        motion("pan", 6.91, 13.0)
        finishMotion(view, map)
        val pan = System.nanoTime()
        jump(view, map) { map.moveCamera(camera(COLOGNE.lon, 13.0)) }
        report("pan.settle", ms(pan))
        motion("zoom", COLOGNE.lon, 16.8)
        finishMotion(view, map)
        val zoom = System.nanoTime()
        jump(view, map) { map.moveCamera(camera(COLOGNE.lon, 13.0)) }
        report("zoom.settle", ms(zoom))
        checkMap(map, view)
        jump(view, map) { map.moveCamera(camera(COLOGNE.lon, 16.8, 50.0)) }
        motion("navigation", 6.955, 16.8, 50.0)
    }

    /** From the view-model call until Main resumes after the first frame callback following readiness. */
    private suspend fun actions(vm: AppViewModel) {
        suspend fun timed(name: String, block: suspend () -> Unit) {
            val start = System.nanoTime()
            block()
            frame()
            report(name, ms(start))
        }
        vm.openSearch()
        suspend fun result() {
            vm.onQueryChange("Rudolfplatz")
            vm.ui.first { it.searchLoad == Load.DONE && it.results.firstOrNull()?.name == "Rudolfplatz" }
        }
        vm.onQueryChange("Rud")
        delay(75)
        vm.onQueryChange("Rudol")
        delay(75)
        timed("search.typed") { result() }
        vm.onQueryChange("")
        frame()
        timed("search.repeat") { result() }
        val destination = vm.ui.value.results.first()
        vm.back()
        timed("loading.place") {
            vm.onPoiTapped("Tram Rudolfplatz", TRAM_STOP)
            vm.ui.first { it.place?.osmId != null && it.placeExtras.media != null && it.placeExtras.forecast != null }
        }
        timed("routing.first") {
            vm.directionsTo(destination)
            vm.ui.first { it.routeLoad == RouteLoad.READY && it.routes.isNotEmpty() }
        }
    }

    private suspend fun traffic() = coroutineScope {
        fun reply(name: String) = HttpResponse(200, testContext.assets.open("fixtures/traffic/$name-utrecht.json")
            .bufferedReader().use { it.readText() })
        val responses = mapOf(
            "events" to reply("events-brief"), "shapes" to reply("flow-shapes"), "speeds" to reply("flow-speeds"),
        )
        val feed = TrafficFeed(this, TrafficApi(object : Http {
            override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse {
                delay(30) // same latency as FakeHttp
                return responses.getValue(path.substringAfterLast('/'))
            }
            override suspend fun postJson(path: String, body: String): HttpResponse = error(path)
        }))
        val start = System.nanoTime()
        feed.onView(BBox(5.02, 52.03, 5.18, 52.15), 12.0)
        feed.events.first { it.isNotEmpty() }
        feed.flow.first { it.size == 7 }
        report("loading.traffic", ms(start))
    }
}
