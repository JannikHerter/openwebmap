package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.AirStation
import org.openwebmap.app.core.api.RadarAround
import org.openwebmap.app.core.api.RadarFrame
import org.openwebmap.app.core.api.RadarFrames
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import java.io.File
import java.time.Instant

/** The web app's map/legends.app.test.ts, legend.test.ts, and the states of the air and radar layers. */
class LayerStateTest {
    private val hiking = DrawnLayer("owm-overlays", listOf("owm-routes-hiking"), 5.0)

    private fun DrawnState.rest(zoom: Double = 14.0, drawn: Boolean = false, served: Boolean = true) =
        look(zoom, rested = true, { drawn }, { served }).let { state }

    @Test
    fun `a layer of tiles says why the map shows nothing of it`() {
        val layer = DrawnState(hiking)
        assertEquals(LayerState.Loading, layer.state)
        assertEquals(LayerState.Empty, layer.rest())
        assertEquals(LayerState.NotHere, layer.rest(served = false))
        assertEquals(LayerState.Zoom, layer.rest(zoom = 3.0))
        // tiles still on their way
        layer.look(14.0, rested = false, { false }, { true })
        assertEquals(LayerState.Loading, layer.state)
        assertNull(layer.rest(drawn = true))
        // moved: what was drawn stays until the map rests
        layer.onMove()
        layer.onTileAsked("0", fresh = true)
        assertNull(layer.state)
    }

    @Test
    fun `tiles that come after the map's first rest are looked at again`() {
        val layer = DrawnState(hiking)
        layer.rest()
        layer.onTileAsked("0", fresh = true)
        assertEquals(LayerState.Loading, layer.state)
        assertNull(layer.rest(drawn = true))
    }

    @Test
    fun `a failed tile counts until it loads, or another does after a move`() {
        val layer = DrawnState(hiking)
        layer.onTileFailed("1")
        assertEquals(LayerState.Failed, layer.rest(drawn = true))
        layer.onTileLoaded("2")
        assertEquals(LayerState.Failed, layer.state)
        layer.onTileLoaded("1")
        assertNull(layer.rest(drawn = true))

        layer.onTileFailed("3")
        layer.onMove()
        assertEquals(LayerState.Failed, layer.rest())
        layer.onTileLoaded("4")
        assertNull(layer.rest(drawn = true))
        // drawn from the cache, only the newer one can't be had
        layer.onTileFailed("4")
        assertNull(layer.rest(drawn = true))
        // the map had dropped it: now it is missing
        layer.onTileAsked("4", fresh = true)
        layer.onTileFailed("4")
        assertEquals(LayerState.Failed, layer.rest(drawn = true))
        // moved to tiles that are there already: none loads
        layer.onTileFailed("5")
        layer.onMove()
        assertNull(layer.rest(drawn = true))
    }

    @Test
    fun `an archive whose index fails is not an empty place`() {
        val layer = DrawnState(hiking)
        // zoomed out nothing is asked for, and nothing has failed
        layer.look(3.0, rested = false, { false }, { true })
        layer.onNoAnswer()
        assertEquals(LayerState.Zoom, layer.state)
        layer.look(14.0, rested = false, { false }, { true })
        layer.onNoAnswer()
        assertEquals(LayerState.Failed, layer.state)
        // MapLibre asked again, and it was there
        layer.onTileAsked("0", fresh = true)
        assertEquals(LayerState.Loading, layer.state)
        layer.onNoAnswer()
        assertEquals(LayerState.Loading, layer.state)
        assertEquals(LayerState.Empty, layer.rest())

        // outside the archive's area no tile is ever asked for, however long the rest of the map takes
        val beyond = DrawnState(hiking)
        beyond.onNoAnswer()
        assertEquals(LayerState.NotHere, beyond.rest(served = false))
    }

    @Test
    fun `the air layer tells an empty view from one without a network of stations`() {
        val now = Instant.parse("2026-12-06T10:00:00Z").toEpochMilli()
        val stations = listOf(AirStation(id = "a", name = "a", lon = 6.9, lat = 50.9, index = 0, measuredAt = "2026-12-06T09:00:00Z", source = "", license = ""))
        fun at(lon: Double, lat: Double, nowMs: Long = now, list: List<AirStation>? = stations, failed: Boolean = false) =
            airState(list, failed, BBox(lon - 0.1, lat - 0.1, lon + 0.1, lat + 0.1), LngLat(lon, lat), nowMs)
        assertNull(at(6.9, 50.9))
        assertEquals(LayerState.Empty, at(7.5, 50.9))
        assertEquals(LayerState.NotHere, at(2.35, 48.86))
        assertEquals(LayerState.Old("2026-12-06T09:00:00Z"), at(6.9, 50.9, now + 3 * 3_600_000))
        assertEquals(LayerState.Loading, at(6.9, 50.9, list = null))
        assertEquals(LayerState.Failed, at(6.9, 50.9, list = null, failed = true))
    }

    @Test
    fun `the radar says when its newest image is old, and where it has none`() {
        val now = Instant.parse("2026-11-24T15:10:00Z").toEpochMilli()
        val frames = RadarFrames(
            listOf(RadarFrame("now", "2026-11-24T15:00:00Z")), now = "now", minZoom = 4.0, bounds = listOf(1.5, 45.5, 18.5, 56.0),
        )
        val koeln = BBox(6.8, 50.8, 7.1, 51.0)
        val madrid = BBox(-3.8, 40.3, -3.6, 40.5)
        assertNull(radarState(frames, false, koeln, 10.0, now))
        assertEquals(LayerState.Zoom, radarState(frames, false, koeln, 3.0, now))
        assertEquals(LayerState.NotHere, radarState(frames, false, madrid, 10.0, now))
        assertNull(radarState(frames.copy(around = RadarAround(listOf(-12.0, 36.0, 32.0, 64.0))), false, madrid, 10.0, now))
        assertEquals(LayerState.Old("2026-11-24T15:00:00Z"), radarState(frames, false, koeln, 10.0, now + 3_600_000))
        assertEquals(LayerState.Loading, radarState(null, false, koeln, 10.0, now))
        assertEquals(LayerState.Failed, radarState(null, true, koeln, 10.0, now))
    }

    @Test
    fun `the exported keys name what is drawn at the zoom`() {
        val legends = parseLegends(File("src/main/assets/style/legend.json").readText())
        assertEquals(setOf("transit", "hiking", "cycling", "contours", "indoor", "pistes", "lifts", "cycleways", "trails"), legends.keys)
        fun labels(id: String, zoom: Double) = keyAt(legends.getValue(id).key.getValue("light"), zoom).let { (shown, more) -> shown.map { it.n ?: it.label } to more }
        assertEquals(listOf<Any>("legendLongRoute") to true, labels("hiking", 6.0))
        assertEquals(listOf<Any>("legendLongRoute", "networkRegional", "networkLocal", "legendJunction") to false, labels("hiking", 14.0))
        assertEquals(listOf<Any>(50, 250) to false, labels("contours", 11.5))
        assertEquals(listOf<Any>(5, 25) to false, labels("contours", 17.0))
        assertEquals(listOf<Any>("sacPartT1", "trailMountain", "trailAlpine", "trailFerrata") to false, labels("trails", 12.0))
        assertEquals(listOf<Any>("cycleTrack", "cycleShared", "cycleStreet") to true, labels("cycleways", 11.0))
        for (layer in legends.values) assertTrue(layer.key.keys.containsAll(listOf("light", "dark", "satellite")))
    }

    /** The lines are computed here, the key comes from the web app. */
    @Test
    fun `the contour key has the steps of our lines`() {
        val key = parseLegends(File("src/main/assets/style/legend.json").readText()).getValue("contours").key.getValue("light")
        for (zoom in 11..15) {
            val steps = org.openwebmap.app.core.contours.CONTOUR_THRESHOLDS.getValue(zoom).map { it.toInt() }
            assertEquals(steps, keyAt(key, zoom.toDouble()).first.map { it.n })
        }
    }
}
