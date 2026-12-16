package org.openwebmap.app

import android.graphics.RectF
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.maplibre.android.style.layers.Property
import org.openwebmap.app.core.api.FlowLevel
import org.openwebmap.app.core.api.FlowSegment
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.map.LAYER_EVENT_LINES
import org.openwebmap.app.map.LAYER_EVENT_POINTS
import org.openwebmap.app.map.LAYER_MARKERS
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.MapStyleKind
import org.openwebmap.app.map.MapTap
import org.openwebmap.app.map.MePuck
import org.openwebmap.app.ui.MapEvents
import org.openwebmap.app.ui.MapSurface

/** Exercise real MapLibre sources without a gateway. Only the app's own features are drawn. */
@RunWith(AndroidJUnit4::class)
class MapOverlaysTest {
    @get:Rule
    val compose = createComposeRule()

    private var controller: MapController? = null

    private fun waitFor(condition: MapController.() -> Boolean) {
        compose.waitUntil(20_000) { compose.runOnUiThread { controller?.condition() == true } }
    }

    private fun MapController.drawn(id: String): Boolean {
        val area = RectF(0f, 0f, map.width.toFloat(), map.height.toFloat())
        return map.queryRenderedFeatures(area, id).isNotEmpty()
    }

    private fun MapController.expect(value: String, vararg layers: String) {
        for (id in layers) assertEquals(id, value, map.style?.getLayer(id)?.visibility?.value)
    }

    @Test
    fun emptyOverlaysWakeUpAndRememberTheirDataAcrossStyles() {
        val shape = List(320) { LngLat(COLOGNE.lon + (it - 160) * 0.00002, COLOGNE.lat) }
        val route = Route("r", TravelMode.CAR, shape = shape, maneuvers = emptyList(), lengthM = 450.0, timeS = 60.0)
        val report = TrafficEvent("jam", "test", TrafficEventKind.CLOSURE, "Closure", geometry = EventGeometry.Line(shape))
        val events = object : MapEvents {
            override fun onReady(controller: MapController) {
                this@MapOverlaysTest.controller = controller
                controller.follow(COLOGNE, 0.0, 14.0, 0.0, durationMs = 0)
                controller.setMe(MePuck(COLOGNE, null, null))
                controller.setStyle(MapStyleKind.LIGHT, "", "en")
            }
            override fun onTap(tap: MapTap, at: LngLat) = Unit
            override fun onLongPress(at: LngLat) = Unit
            override fun onMovedByUser() = Unit
            override fun onIdle(controller: MapController) = Unit
        }
        compose.setContent { MapSurface(events, Modifier.fillMaxSize()) }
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
    }
}
