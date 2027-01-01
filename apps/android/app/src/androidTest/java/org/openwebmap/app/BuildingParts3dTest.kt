package org.openwebmap.app

import android.graphics.Bitmap
import android.graphics.Color
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.style.layers.FillExtrusionLayer
import org.maplibre.android.style.sources.VectorSource
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.PM_HEADER_BYTES
import org.openwebmap.app.core.geo.zxyToTileId
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.MapStyleKind
import org.openwebmap.app.map.MapTap
import org.openwebmap.app.map.MePuck
import org.openwebmap.app.map.NavigationIcon
import org.openwebmap.app.ui.MapEvents
import org.openwebmap.app.ui.MapSurface
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.GZIPOutputStream
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.sinh

/**
 * MapLibre really draws an outline with building parts flat, from tiles of our own: a church
 * (100 m high as an outline) with a low part in it, and a tower block just as high without
 * parts. What stands hides the ground behind it.
 */
@RunWith(AndroidJUnit4::class)
class BuildingParts3dTest {
    @get:Rule
    val compose = createComposeRule()

    private var controller: MapController? = null

    /** A square of the tile (its 4096 units are 770 m here). */
    private class Building(val id: Int, val kind: String, val height: Int, val x: Int, val y: Int, val size: Int)

    private val church = Building(1, "building", 100, x = 1700, y = 1915, size = 266)
    private val chapel = Building(2, "building_part", 10, x = 1730, y = 1945, size = 206)
    private val block = Building(3, "building", 100, x = 2130, y = 1915, size = 266)

    private fun at(x: Int, y: Int): LngLat {
        val n = (1 shl Z).toDouble()
        val lat = Math.toDegrees(atan(sinh(PI * (1 - 2 * (Y + y / 4096.0) / n))))
        return LngLat((X + x / 4096.0) / n * 360 - 180, lat)
    }

    private fun MapController.marked(b: Building): Boolean =
        map.style?.takeIf { it.isFullyLoaded }?.getSourceAs<VectorSource>("protomaps")
            ?.getFeatureState("buildings", b.id.toString())?.get("hasParts")?.asBoolean == true

    private fun waitFor(condition: MapController.() -> Boolean) {
        compose.waitUntil(30_000) { compose.runOnUiThread { controller?.condition() == true } }
    }

    private fun picture(): Bitmap {
        val taken = AtomicReference<Bitmap>()
        compose.runOnUiThread { checkNotNull(controller).map.snapshot(taken::set) }
        compose.waitUntil(30_000) { taken.get() != null }
        return taken.get()
    }

    /** Whether the picture shows the open ground 40 m north of the building (the view looks north). */
    private fun Bitmap.groundBehind(b: Building): Boolean {
        fun color(at: LngLat): Int = compose.runOnUiThread {
            val map = checkNotNull(controller).map
            val p = map.projection.toScreenLocation(LatLng(at.lat, at.lon))
            getPixel((p.x * width / map.width).toInt(), (p.y * height / map.height).toInt())
        }
        val ground = color(at(2048, 2400))
        val behind = color(at(b.x + b.size / 2, b.y - 213))
        return listOf(Color::red, Color::green, Color::blue).all { abs(it(ground) - it(behind)) <= 3 }
    }

    /** The marks reach the picture with the next frame. */
    private fun waitForPicture() = compose.waitUntil(30_000) {
        picture().run { groundBehind(church) && !groundBehind(block) }
    }

    /** A band inside the south face alternates between walls and windows.
     * The old single-colour extrusions had one shade across each row. */
    private fun Bitmap.windows(): Boolean = compose.runOnUiThread {
        val map = checkNotNull(controller).map
        val values = (30..block.size - 30 step 2).map { dx ->
            val p = at(block.x + dx, block.y - 180)
            val screen = map.projection.toScreenLocation(LatLng(p.lat, p.lon))
            Color.red(getPixel((screen.x * width / map.width).toInt(), (screen.y * height / map.height).toInt()))
        }
        values.max() - values.min() > 25
    }

    private fun MapController.gradient() =
        map.style?.getLayerAs<FillExtrusionLayer>("owm-buildings-3d")?.fillExtrusionVerticalGradient?.value

    @Test
    fun anOutlineWithPartsLiesFlatAndStaysSoInAnotherStyleAndRenderer() {
        val app = ApplicationProvider.getApplicationContext<OwmApp>()
        // a "server" of files: MapLibre isn't idle before every archive of the style has answered
        val server = File(app.cacheDir, "building-parts")
        for (name in listOf("basemap", "world-low", "overlays")) {
            File(server, "tiles/$name.pmtiles").apply { parentFile?.mkdirs() }.writeBytes(archive(tile(church, chapel, block)))
        }
        fun MapController.show(kind: MapStyleKind) = setStyle(kind, "file://$server", "en", offline = true)
        val events = object : MapEvents {
            override fun onReady(controller: MapController) {
                this@BuildingParts3dTest.controller = controller
                controller.follow(at(2048, 2048), 0.0, 16.5, 50.0, durationMs = 0)
                // Even a pending Wi-Fi opt-in must not enable an offline raster.
                controller.setGroundColours(true)
                controller.show(MapStyleKind.LIGHT)
            }
            override fun onTap(tap: MapTap, at: LngLat) = Unit
            override fun onLongPress(at: LngLat) = Unit
            override fun onMovedByUser() = Unit
            override fun onIdle(controller: MapController) = Unit
        }
        compose.setContent { MapSurface(events, Modifier.fillMaxSize()) }
        waitFor { marked(church) && !marked(block) }
        waitForPicture()
        assertTrue("missing window detail", picture().windows())

        // A signal drop alone keeps this style and its building state.
        compose.runOnUiThread {
            val c = checkNotNull(controller)
            fun showingGround() = c.map.style?.getLayer("owm-ground")?.visibility?.value == "visible"
            assertTrue(!showingGround())
            c.setStyle(MapStyleKind.LIGHT, "file://$server", "en", offline = false)
            assertTrue(showingGround())
            c.show(MapStyleKind.LIGHT)
            assertTrue(!showingGround())
        }

        // The target behind the block should be visible while following.
        // Leaving guidance restores the same wall without a style reload.
        compose.runOnUiThread {
            val c = checkNotNull(controller)
            c.setTurn(listOf(at(2000, 1700), at(2010, 1680), at(2020, 1700), at(2000, 1700)))
            c.setMe(MePuck(at(2048, 2048), null, 0.0, icon = NavigationIcon.CAR))
            c.follow(at(block.x + block.size / 2, block.y - 213), 0.0, 16.5, 50.0, durationMs = 0)
        }
        waitFor {
            gradient() == false &&
                map.style?.getLayer("owm-turn-arrow")?.visibility?.value == "visible" &&
                map.style?.getLayer("owm-shadow")?.visibility?.value == "none" &&
                map.style?.getLayer("owm-ground")?.visibility?.value == "none" &&
                map.style?.getLayer("roads_labels_minor")?.visibility?.value == "none" &&
                map.style?.getLayer("address_label")?.visibility?.value == "none"
        }
        compose.waitUntil(30_000) { picture().groundBehind(block) }
        compose.runOnUiThread { checkNotNull(controller).stopFollowing() }
        waitFor {
            gradient() == true &&
                map.style?.getLayer("owm-turn-arrow")?.visibility?.value == "none" &&
                map.style?.getLayer("owm-shadow")?.visibility?.value == "visible" &&
                map.style?.getLayer("roads_labels_minor")?.visibility?.value == "visible" &&
                map.style?.getLayer("address_label")?.visibility?.value == "visible"
        }
        waitForPicture()
        compose.runOnUiThread {
            checkNotNull(controller).apply {
                setMe(null)
                setTurn(emptyList())
            }
        }

        compose.runOnUiThread { checkNotNull(controller).show(MapStyleKind.DARK) }
        waitFor { marked(church) && !marked(block) }
        waitForPicture()

        // Android took the map's surface away in the background: MapLibre's new renderer has no marks
        compose.runOnUiThread {
            val map = checkNotNull(controller)
            checkNotNull(map.map.style?.getSourceAs<VectorSource>("protomaps")).removeFeatureState("buildings", null, null)
        }
        waitFor { !marked(church) }
        compose.runOnUiThread { checkNotNull(controller).onNewRenderer() }
        waitFor { marked(church) && !marked(block) }
        waitForPicture()
    }

    // ---- a PMTiles archive with one tile ------------------------------------------------------

    private fun tile(vararg buildings: Building): ByteArray = ByteArrayOutputStream().apply {
        message(3) {
            message(1) { write("buildings".toByteArray()) }
            val kinds = buildings.map { it.kind }.distinct()
            val heights = buildings.map { it.height }.distinct()
            for (b in buildings) message(2) {
                number(1, b.id)
                message(2) { for (v in listOf(0, kinds.indexOf(b.kind), 1, kinds.size + heights.indexOf(b.height))) varint(v) }
                number(3, 3) // POLYGON
                message(4) {
                    varint(9) // MoveTo once
                    varint(b.x shl 1)
                    varint(b.y shl 1)
                    varint((3 shl 3) or 2) // LineTo three times, clockwise
                    for ((dx, dy) in listOf(b.size to 0, 0 to b.size, -b.size to 0)) {
                        varint((dx shl 1) xor (dx shr 31))
                        varint((dy shl 1) xor (dy shr 31))
                    }
                    varint(15) // ClosePath
                }
            }
            message(3) { write("kind".toByteArray()) }
            message(3) { write("height".toByteArray()) }
            for (kind in kinds) message(4) { message(1) { write(kind.toByteArray()) } }
            for (height in heights) message(4) { number(5, height) }
            number(5, 4096)
            number(15, 2) // MVT version
        }
    }.toByteArray()

    private fun archive(tile: ByteArray): ByteArray {
        val data = gzip(tile)
        val directory = gzip(
            ByteArrayOutputStream().apply {
                varint(1) // one entry: its tile id, run length, length and offset (+ 1)
                varint(zxyToTileId(Z, X, Y).toInt())
                varint(1)
                varint(data.size)
                varint(1)
            }.toByteArray(),
        )
        val metadata = gzip("{}".toByteArray())
        val header = ByteBuffer.allocate(PM_HEADER_BYTES).order(ByteOrder.LITTLE_ENDIAN)
        header.put("PMTiles".toByteArray()).put(3)
        val metadataAt = PM_HEADER_BYTES + directory.size
        val tilesAt = metadataAt + metadata.size
        for (v in listOf(PM_HEADER_BYTES, directory.size, metadataAt, metadata.size, tilesAt, 0, tilesAt, data.size, 1, 1, 1)) header.putLong(v.toLong())
        header.put(1).put(2).put(2).put(1).put(Z.toByte()).put(Z.toByte()) // clustered, gzip twice, MVT, the zooms
        for (v in listOf(6, 50, 8, 52)) header.putInt(v * 10_000_000) // the bounds
        header.put(Z.toByte()).putInt(70_000_000).putInt(510_000_000)
        return header.array() + directory + metadata + data
    }

    private fun gzip(bytes: ByteArray) = ByteArrayOutputStream().also { out -> GZIPOutputStream(out).use { it.write(bytes) } }.toByteArray()

    private fun ByteArrayOutputStream.varint(value: Int) {
        var n = value
        while (n >= 128) {
            write((n and 127) or 128)
            n = n ushr 7
        }
        write(n)
    }

    private fun ByteArrayOutputStream.number(field: Int, value: Int) {
        varint(field shl 3)
        varint(value)
    }

    private fun ByteArrayOutputStream.message(field: Int, fill: ByteArrayOutputStream.() -> Unit) {
        val bytes = ByteArrayOutputStream().apply(fill)
        varint((field shl 3) or 2)
        varint(bytes.size())
        bytes.writeTo(this)
    }

    private companion object {
        // the tile of the Kölner Dom
        const val Z = 15
        const val X = 17017
        const val Y = 10978
    }
}
