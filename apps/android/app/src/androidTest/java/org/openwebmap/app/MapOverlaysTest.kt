package org.openwebmap.app

import android.graphics.Bitmap
import android.graphics.RectF
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.location.LocationIndicatorLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyValue
import org.maplibre.geojson.LineString
import org.openwebmap.app.core.api.FlowLevel
import org.openwebmap.app.core.api.FlowSegment
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.ShownPlace
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.map.LAYER_EVENT_LINES
import org.openwebmap.app.map.LAYER_EVENT_POINTS
import org.openwebmap.app.map.LAYER_MARKERS
import org.openwebmap.app.map.LAYER_SAVED
import org.openwebmap.app.map.LAYER_SAVED_NAMES
import org.openwebmap.app.map.LAYER_TREES
import org.openwebmap.app.map.LAYER_TREE_ROWS
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.MapStyleKind
import org.openwebmap.app.map.MapTap
import org.openwebmap.app.map.MePuck
import org.openwebmap.app.map.NavigationIcon
import org.openwebmap.app.ui.MapEvents
import org.openwebmap.app.ui.MapSurface
import java.io.File

/** Exercise real MapLibre sources. The app's own overlays work without a gateway. */
@RunWith(AndroidJUnit4::class)
class MapOverlaysTest {
    @get:Rule
    val compose = createComposeRule()

    private lateinit var root: View
    private var controller: MapController? = null
    /** Null until a gesture moves the camera, then whether it has come to rest, animations included. */
    private var settled: Boolean? = null

    private fun waitFor(condition: MapController.() -> Boolean) {
        compose.waitUntil(20_000) { compose.runOnUiThread { controller?.condition() == true } }
    }

    private fun MapController.drawn(id: String): Boolean {
        val area = RectF(0f, 0f, map.width, map.height)
        return map.queryRenderedFeatures(area, id).isNotEmpty()
    }

    /** What the map draws, as a picture among the test's output (as CarMapSurfaceTest's). */
    private fun savePicture(name: String) {
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        var picture: Bitmap? = null
        compose.runOnUiThread { checkNotNull(controller).map.snapshot { picture = it } }
        compose.waitUntil(20_000) { picture != null }
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { checkNotNull(picture).compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun MapController.expect(value: String, vararg layers: String) {
        for (id in layers) assertEquals(id, value, map.style?.getLayer(id)?.visibility?.value)
    }

    private fun showMap(setup: MapController.() -> Unit) {
        val events = object : MapEvents {
            override fun onReady(controller: MapController) {
                this@MapOverlaysTest.controller = controller
                controller.setup()
            }
            override fun onTap(tap: MapTap, at: LngLat) = Unit
            override fun onLongPress(at: LngLat) = Unit
            override fun onMovedByUser() {
                settled = false
            }
            override fun onIdle(controller: MapController) {
                if (settled != null) settled = true
            }
        }
        compose.setContent {
            root = LocalView.current
            MapSurface(events, Modifier.fillMaxSize())
        }
    }

    @Test
    fun theBenchmarkViewsHaveRoadsShieldsPlacesAndBuildings() {
        assumeTrue("requires the gateway's map archives", InstrumentationRegistry.getArguments().getString("owmLive") == "true")
        val server = ApplicationProvider.getApplicationContext<OwmApp>().container.settings.serverUrl
        showMap {
            follow(COLOGNE, 0.0, 13.0, 0.0, durationMs = 0)
            setStyle(MapStyleKind.LIGHT, server, "en")
        }
        fun MapController.roadsAndSigns(lon: Double): Boolean {
            val style = map.style ?: return false
            if (!style.isFullyLoaded) return false
            val area = RectF(0f, 0f, map.width, map.height)
            // A camera move can update the target before the first frame of the new area.
            val roads = map.queryRenderedFeatures(area, "roads_major", "roads_minor")
            if (roads.none { road ->
                (road.geometry() as? LineString)?.coordinates()?.any { kotlin.math.abs(it.longitude() - lon) < 0.006 } == true
            }) return false
            val ids = style.layers.map { it.id }.filter { it.startsWith("roads_shields") }
            return ids.isNotEmpty() && map.queryRenderedFeatures(area, *ids.toTypedArray()).isNotEmpty()
        }
        fun move(at: LngLat, zoom: Double, tilt: Double = 0.0) = compose.runOnUiThread {
            checkNotNull(controller).follow(at, 0.0, zoom, tilt, durationMs = 0)
        }
        waitFor { roadsAndSigns(COLOGNE.lon) && map.style?.getSource("owm-overlays")?.prefetchZoomDelta == 0 }
        // Opening a different style offline, without a region, reads the cached roads'
        // own numbers. Opening the light map online uses the server's tiles again.
        compose.runOnUiThread { checkNotNull(controller).setStyle(MapStyleKind.DARK, server, "en", offline = true) }
        waitFor {
            map.style?.getSource("owm-shields") == null && map.style?.getLayer("roads_shields_de") != null &&
                roadsAndSigns(COLOGNE.lon) && drawn("roads_shields_de")
        }
        compose.runOnUiThread { checkNotNull(controller).setStyle(MapStyleKind.LIGHT, server, "en") }
        waitFor { map.style?.getSource("owm-shields") != null && roadsAndSigns(COLOGNE.lon) }
        move(LngLat(6.91, COLOGNE.lat), 13.0)
        waitFor { center.lon < 6.92 && roadsAndSigns(6.91) }
        move(COLOGNE, 16.8)
        waitFor { zoom > 16 && drawn("roads_minor") && drawn("buildings") && drawn("pois") }
        move(LngLat(6.955, COLOGNE.lat), 16.8, 50.0)
        waitFor { tilted && drawn("owm-buildings-3d") && drawn("roads_minor") && drawn("pois") }

        // The extra POIs and rooms live in z15 tiles. Only the waymarked
        // routes and junctions have useful tiles at lower zooms.
        fun layers(options: MapLayers) = compose.runOnUiThread {
            checkNotNull(controller).setStyle(MapStyleKind.LIGHT, server, "en", layers = options)
        }
        move(COLOGNE, 17.2)
        layers(MapLayers(indoor = true))
        waitFor {
            map.style?.getSource("owm-overlays")?.prefetchZoomDelta == 0 &&
                indoorLevels(RectF(0f, 0f, map.width, map.height)).isNotEmpty()
        }
        move(COLOGNE, 13.0)
        layers(MapLayers(hiking = true, cycling = true))
        waitFor {
            map.style?.getLayer("owm-routes-hiking") != null && map.style?.getSource("owm-overlays")?.prefetchZoomDelta != 0 &&
                drawn("owm-routes-hiking") && drawn("owm-routes-cycling")
        }
    }

    // MapLibre checks the ratio of successive touch pressures. Compose's pinch helper sends
    // zero pressure, so send finger contacts to the Android view with explicit timestamps.
    private fun twoFingers(steps: Int, interval: Long = 16, offsetsDp: (Int) -> Pair<Float, Float>) = compose.runOnIdle {
        val density = root.resources.displayMetrics.density
        val ids = Array(2) { i ->
            MotionEvent.PointerProperties().apply {
                id = i
                toolType = MotionEvent.TOOL_TYPE_FINGER
            }
        }
        val points = Array(2) { MotionEvent.PointerCoords().apply { pressure = 1f } }
        val down = SystemClock.uptimeMillis() - steps * interval
        fun dispatch(action: Int, fingers: Int, step: Int) {
            val (halfSpan, y) = offsetsDp(step)
            points[0].x = root.width / 2f - halfSpan * density
            points[1].x = root.width / 2f + halfSpan * density
            for (p in points) p.y = root.height / 2f + y * density
            val event = MotionEvent.obtain(
                down, down + step * interval, action, fingers, ids, points,
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0,
            )
            try {
                root.dispatchTouchEvent(event)
            } finally {
                event.recycle()
            }
        }
        val second = 1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT
        dispatch(MotionEvent.ACTION_DOWN, 1, 0)
        dispatch(MotionEvent.ACTION_POINTER_DOWN or second, 2, 0)
        for (i in 1..steps) dispatch(MotionEvent.ACTION_MOVE, 2, i)
        dispatch(MotionEvent.ACTION_POINTER_UP or second, 2, steps)
        dispatch(MotionEvent.ACTION_UP, 1, steps)
    }

    @Test
    fun aSlowSteadyPinchStartsZooming() {
        showMap {
            jumpTo(COLOGNE, 12.0)
            setStyle(MapStyleKind.LIGHT, "", "en")
        }
        waitFor { map.style?.getLayer("owm-route") != null }
        // Spread by 160 dp in 1.28 s, with no fast movement at the start.
        twoFingers(80) { i -> 34f + i to 0f }
        waitFor { zoom > 12.5 }
    }

    @Test
    fun aShortFastPinchStillZooms() {
        showMap {
            jumpTo(COLOGNE, 12.0)
            setStyle(MapStyleKind.LIGHT, "", "en")
        }
        waitFor { map.style?.getLayer("owm-route") != null }
        twoFingers(4, interval = 8) { i -> 50f + 1.6f * i to 0f }
        // Taken for a two-finger tap, it zooms in first and then out by a whole level.
        waitFor { settled == true }
        val zoom = compose.runOnIdle { checkNotNull(controller).zoom }
        assertTrue("zoom $zoom", zoom > 12.01)
    }

    @Test
    fun aTwoFingerTapStillZoomsOut() {
        showMap {
            jumpTo(COLOGNE, 12.0)
            setStyle(MapStyleKind.LIGHT, "", "en")
        }
        waitFor { map.style?.getLayer("owm-route") != null }
        // Fingers never lift exactly where they landed: these end up 4 dp further apart.
        twoFingers(4) { i -> 50f + 0.5f * i to 0f }
        waitFor { settled == true }
        assertEquals(11.0, compose.runOnIdle { checkNotNull(controller).zoom }, 0.01)
    }

    @Test
    fun twoFingersCanTiltWithoutAccidentallyZooming() {
        showMap {
            follow(COLOGNE, 0.0, 12.0, 22.0, durationMs = 0)
            setStyle(MapStyleKind.LIGHT, "", "en")
        }
        waitFor { map.style?.getLayer("owm-route") != null && map.cameraPosition.tilt > 21.0 }
        // Drift apart by 8 dp just before moving both fingers down.
        twoFingers(36) { i -> 60f + minOf(4, i) to -48f + 3f * maxOf(0, i - 4) }
        waitFor { map.cameraPosition.tilt < 19.0 }
        compose.runOnIdle { assertEquals(12.0, checkNotNull(controller).zoom, 0.01) }
    }

    @Test
    fun quickZoomButtonsAccumulateButAnotherMoveCancelsThePendingTarget() {
        showMap {
            jumpTo(COLOGNE, 12.0)
            setStyle(MapStyleKind.LIGHT, "", "en")
        }
        waitFor { map.style?.getLayer("owm-route") != null }
        compose.runOnUiThread {
            with(checkNotNull(controller)) {
                zoomBy(1.0)
                zoomBy(1.0)
            }
        }
        waitFor { kotlin.math.abs(zoom - 14) < 0.01 }
        compose.runOnUiThread {
            with(checkNotNull(controller)) {
                zoomBy(1.0)
                jumpTo(COLOGNE, 12.0)
                zoomBy(-1.0)
            }
        }
        waitFor { kotlin.math.abs(zoom - 11) < 0.01 }
    }

    @Test
    fun navigationImagesLoadOnDemandAndFollowThePositionAcrossStyles() {
        val car = NavigationIcon.CAR
        val walk = NavigationIcon.WALK
        fun MapController.shows(icon: NavigationIcon): Boolean {
            val area = RectF(0f, 0f, map.width, map.height)
            return map.queryRenderedFeatures(area, "owm-me-position").any { it.getStringProperty("vehicle") == icon.image }
        }
        fun MapController.beamTo() = (map.style?.getLayer("owm-me-cone") as? LocationIndicatorLayer)
            ?.takeIf { it.visibility.value == Property.VISIBLE }?.let { (it.bearing as PropertyValue<*>).value as? Number }?.toDouble()
        showMap {
            follow(COLOGNE, 0.0, 14.0, 0.0, durationMs = 0)
            setMe(MePuck(COLOGNE, null, null))
            setStyle(MapStyleKind.LIGHT, "", "en")
        }
        waitFor { map.style?.getLayer("owm-me-position") != null && drawn("owm-me-dot") }
        val light = compose.runOnUiThread {
            with(checkNotNull(controller)) {
                val style = checkNotNull(map.style)
                assertNull(style.getImage(car.image))
                setMe(MePuck(COLOGNE, null, 90.0, icon = car))
                style
            }
        }
        waitFor { shows(car) && !drawn("owm-me-dot") }
        compose.runOnUiThread {
            assertNull(light.getImage(walk.image))
            checkNotNull(controller).setMe(MePuck(COLOGNE, null, 90.0, heading = 45.0, icon = walk))
        }
        waitFor { shows(walk) && drawn("owm-me-cone") && beamTo() == 45.0 }
        compose.runOnUiThread { checkNotNull(controller).setStyle(MapStyleKind.DARK, "", "de") }
        // The current icon must survive a new style even without another position update.
        waitFor {
            val style = map.style
            style != null && style !== light && style.isFullyLoaded && shows(walk) && drawn("owm-me-cone") && beamTo() == 45.0
        }
        compose.runOnUiThread {
            with(checkNotNull(controller)) {
                assertNull(checkNotNull(map.style).getImage(car.image))
                setMe(null)
                expect(Property.NONE, "owm-me-position", "owm-me-cone", "owm-me-dot")
            }
        }
    }

    @Test
    fun emptyOverlaysWakeUpAndRememberTheirDataAcrossStyles() {
        val shape = List(320) { LngLat(COLOGNE.lon + (it - 160) * 0.00002, COLOGNE.lat) }
        val route = Route("r", TravelMode.CAR, shape = shape, maneuvers = emptyList(), lengthM = 450.0, timeS = 60.0)
        val report = TrafficEvent("jam", "test", TrafficEventKind.CLOSURE, "Closure", geometry = EventGeometry.Line(shape))
        showMap {
            follow(COLOGNE, 0.0, 14.0, 0.0, durationMs = 0)
            setMe(MePuck(COLOGNE, null, null))
            setStyle(MapStyleKind.LIGHT, "", "en")
        }
        waitFor { map.style?.getLayer("owm-route") != null && drawn("owm-me-dot") }
        compose.runOnUiThread {
            with(checkNotNull(controller)) {
                expect(Property.NONE, "owm-route", "owm-transit", "owm-sketch-fill", LAYER_MARKERS, LAYER_EVENT_LINES, "owm-flow")
                setRoutes(listOf(route), 0)
                setTraveled(shape, Snap(275, shape[276], 0.0, 390.0))
                setTrafficVisible(false)
                setFlow(listOf(FlowSegment(1, FlowLevel.JAM, 5.0, shape)))
                setEvents(listOf(report))
                expect(Property.NONE, LAYER_EVENT_LINES, LAYER_EVENT_POINTS, "owm-flow")
                setTrafficVisible(true)
                expect(Property.VISIBLE, LAYER_EVENT_LINES, LAYER_EVENT_POINTS, "owm-flow")
            }
        }
        waitFor { drawn("owm-route") && drawn("owm-route-prefix") && drawn("owm-route-traveled") && drawn(LAYER_EVENT_LINES) }
        compose.runOnUiThread {
            with(checkNotNull(controller)) {
                // Traffic leaves and returns with connectivity. Its layer must still respond
                // immediately on the same map while following a route without a region.
                setStyle(MapStyleKind.LIGHT, "", "en", offline = true)
                setTrafficVisible(false)
                expect(Property.NONE, LAYER_EVENT_LINES, "owm-flow")
                setStyle(MapStyleKind.LIGHT, "", "en")
                setTrafficVisible(true)
                expect(Property.VISIBLE, LAYER_EVENT_LINES, "owm-flow")
                setEvents(emptyList())
                expect(Property.NONE, LAYER_EVENT_LINES, LAYER_EVENT_POINTS)
                expect(Property.VISIBLE, "owm-flow")
                setEvents(listOf(report))
                setTrafficVisible(false)
                // An unavailable region still has local shield expressions and our own overlays.
                setStyle(MapStyleKind.DARK, "", "de", offlineMap = "/no-region.pmtiles")
                setMarkers(listOf(Place("pin", "Pin", COLOGNE) to "destination"))
            }
        }
        waitFor { map.style?.getLayer("roads_shields_de_3") != null && drawn(LAYER_MARKERS) && drawn("owm-route") }
        compose.runOnUiThread {
            with(checkNotNull(controller)) {
                expect(Property.VISIBLE, "owm-route-prefix", "owm-route-traveled", "owm-me-dot")
                expect(Property.NONE, LAYER_EVENT_LINES, LAYER_EVENT_POINTS, "owm-flow")
                setTrafficVisible(true)
                expect(Property.VISIBLE, LAYER_EVENT_LINES, LAYER_EVENT_POINTS, "owm-flow")
                setFlow(emptyList())
                setRoutes(emptyList(), 0)
                setTraveled(null, null)
                setMarkers(emptyList())
                setMe(null)
                expect(Property.NONE, "owm-route", "owm-route-prefix", "owm-route-traveled", LAYER_MARKERS, "owm-me-dot", "owm-flow")
            }
        }
        waitFor { drawn(LAYER_EVENT_LINES) && !drawn(LAYER_MARKERS) && !drawn("owm-route") }
        // the user's saved places: an emoji each, also in the next style, and a tap finds them
        val dom = LngLat(COLOGNE.lon, COLOGNE.lat + 0.004)
        val places = listOf(
            ShownPlace(Place("node/1", "Kölner Dom", dom), "🏛️", "Dom"),
            ShownPlace(Place("node/2", "Brauhaus", LngLat(COLOGNE.lon + 0.004, COLOGNE.lat + 0.002)), "🍽️", "Brauhaus"),
        )
        compose.runOnUiThread {
            with(checkNotNull(controller)) {
                expect(Property.NONE, LAYER_SAVED, LAYER_SAVED_NAMES)
                setSaved(places, anyZoom = false)
            }
        }
        waitFor { drawn(LAYER_SAVED) && drawn(LAYER_SAVED_NAMES) }
        val dark = compose.runOnUiThread { checkNotNull(controller).map.style }
        compose.runOnUiThread { checkNotNull(controller).setStyle(MapStyleKind.LIGHT, "", "en") }
        waitFor { map.style != null && map.style !== dark && map.style?.isFullyLoaded == true && drawn(LAYER_SAVED) && drawn(LAYER_SAVED_NAMES) }
        savePicture("saved-places")
        compose.runOnUiThread {
            with(checkNotNull(controller)) {
                assertEquals(MapTap.Saved("node/1"), hitTest(map.projection.toScreenLocation(LatLng(dom.lat, dom.lon))))
                // farther out only while its list is open
                jumpTo(COLOGNE, 7.0)
            }
        }
        waitFor { zoom < 8 && !drawn(LAYER_SAVED) }
        compose.runOnUiThread {
            checkNotNull(controller).setSaved(places, anyZoom = true)
        }
        waitFor { drawn(LAYER_SAVED) && !drawn(LAYER_SAVED_NAMES) }
    }

    @Test
    fun treesAreOnATiltedMapNearTheGroundAndNotOnATrip() {
        // (nobody answers there: the layers are the map's all the same)
        val server = "http://127.0.0.1:9"
        val line = List(2) { LngLat(COLOGNE.lon + it * 0.001, COLOGNE.lat) }
        fun MapController.trees() = map.style?.layers?.map { it.id }?.let { ids ->
            ids.filter { it == LAYER_TREE_ROWS || it == LAYER_TREES || it == "roads_runway" }
        }
        val shown = listOf(LAYER_TREE_ROWS, LAYER_TREES, "roads_runway")
        val none = listOf("roads_runway")
        showMap {
            follow(COLOGNE, 0.0, 17.5, 0.0, durationMs = 0)
            setStyle(MapStyleKind.LIGHT, server, "en")
        }
        waitFor { trees() == none }
        fun look(zoom: Double, tilt: Double, expected: List<String>) {
            compose.runOnUiThread { checkNotNull(controller).follow(COLOGNE, 0.0, zoom, tilt, durationMs = 0) }
            waitFor { trees() == expected }
        }
        look(17.5, 50.0, shown)
        look(16.5, 50.0, none)
        look(17.5, 50.0, shown)
        compose.runOnUiThread { checkNotNull(controller).setTraveled(line, null) }
        waitFor { trees() == none }
        compose.runOnUiThread { checkNotNull(controller).setTraveled(null, null) }
        waitFor { trees() == shown }
        compose.runOnUiThread { checkNotNull(controller).setStyle(MapStyleKind.DARK, server, "en") }
        waitFor { trees() == shown }
        compose.runOnUiThread { checkNotNull(controller).setStyle(MapStyleKind.SATELLITE, server, "en") }
        waitFor { trees() == none }
        look(17.5, 0.0, none)
    }
}
