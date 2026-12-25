package org.openwebmap.app.uitest

import android.content.Context
import android.graphics.PointF
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.view.View
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.geometry.LatLngQuad
import org.maplibre.android.location.LocationIndicatorLayer
import org.maplibre.android.maps.MapLibreMapOptions
import org.maplibre.android.maps.RenderingStats
import org.maplibre.android.maps.renderer.MapRenderer
import org.maplibre.android.storage.FileSource
import org.maplibre.android.style.layers.BackgroundLayer
import org.maplibre.android.style.layers.CannotAddLayerException
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.FillExtrusionLayer
import org.maplibre.android.style.layers.FillLayer
import org.maplibre.android.style.layers.HeatmapLayer
import org.maplibre.android.style.layers.HillshadeLayer
import org.maplibre.android.style.layers.Layer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.layers.RasterLayer
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.CannotAddSourceException
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.android.style.sources.ImageSource
import org.maplibre.android.style.sources.Source
import org.maplibre.android.style.sources.VectorSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.annotation.Resetter
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.tan

/*
 * MapLibre for the UI tests on the JVM: its Java half runs as in the app (MapView, the camera's
 * listeners, styles, gestures), and these shadows stand in for the native half, which has no
 * build for a desktop JVM. Robolectric turns every other native method into one that does nothing
 * (`instrumentedPackages` in robolectric.properties).
 *
 * They keep a camera, the list of a style's sources and layers, and which layers are visible.
 * Nothing is drawn, no tile is loaded and no feature is ever found under a tap: what a test
 * wants to know of those belongs on an emulator (docs/android.md#where-a-ui-test-runs).
 */

/** What stands behind the `nativePtr` of MapLibre's sources and layers. */
private object Peers {
    private var last = 0L
    private val ids = HashMap<Long, String>()
    private val layers = HashMap<Long, Layer>()

    fun source(source: Source, id: String) {
        ReflectionHelpers.setField(Source::class.java, source, "nativePtr", ++last)
        ids[last] = id
    }

    fun layer(layer: Layer, id: String) {
        ReflectionHelpers.setField(Layer::class.java, layer, "nativePtr", ++last)
        ids[last] = id
        layers[last] = layer
    }

    fun id(ptr: Long) = ids.getValue(ptr)
    fun layer(ptr: Long) = layers.getValue(ptr)

    fun clear() {
        ids.clear()
        layers.clear()
    }
}

/**
 * The camera and the style. Works in dp as the native map does: a flat Mercator map (512 dp at
 * zoom 0) seen straight from above, also when tilted: the tilt is only remembered. An animated
 * move arrives at once when its time is over, with nothing in between.
 */
@Implements(className = "org.maplibre.android.maps.NativeMapView", isInAndroidSdk = false)
class ShadowNativeMapView {
    @RealObject
    private lateinit var real: Any
    private val main = Handler(Looper.getMainLooper())
    private val ratio: Float get() = ReflectionHelpers.getField(real, "pixelRatio")

    private var width = 0
    private var height = 0
    private var center = LatLng(0.0, 0.0)
    private var zoom = 0.0
    private var tilt = 0.0
    private var bearing = 0.0
    /** top, left, bottom, right */
    private var padding = DoubleArray(4)
    private var minZoom = 0.0
    private var maxZoom = 25.5

    private var json = ""
    private var loaded = false
    private val layers = ArrayList<Layer>()
    private val sources = LinkedHashMap<String, Source>()

    /** The end of the move under way. */
    private var arrival: Runnable? = null

    private fun tell(what: String) = ReflectionHelpers.callInstanceMethod<Unit>(real, what)
    private fun tell(what: String, value: Boolean) =
        ReflectionHelpers.callInstanceMethod<Unit>(real, what, ClassParameter.from(Boolean::class.javaPrimitiveType, value))

    // ---- camera -----------------------------------------------------------------------------

    private fun moveTo(at: LatLng, zoom: Double, tilt: Double, bearing: Double, padding: DoubleArray?, durationMs: Long) {
        nativeCancelTransitions()
        val animated = durationMs > 0
        val arrive = Runnable {
            arrival = null
            center = at
            if (zoom != -1.0) this.zoom = zoom.coerceIn(minZoom, maxZoom)
            if (tilt != -1.0) this.tilt = tilt.coerceIn(0.0, 60.0)
            if (bearing != -1.0) this.bearing = bearing.mod(360.0)
            if (padding != null) this.padding = padding
            tell("onCameraIsChanging")
            tell("onCameraDidChange", animated)
            idle()
        }
        tell("onCameraWillChange", animated)
        if (animated) {
            arrival = arrive
            main.postDelayed(arrive, durationMs)
        } else {
            arrive.run()
        }
    }

    @Implementation
    fun nativeCancelTransitions() {
        val under = arrival ?: return
        arrival = null
        main.removeCallbacks(under)
        tell("onCameraDidChange", true)
    }

    @Implementation
    fun nativeJumpTo(bearing: Double, lat: Double, lon: Double, tilt: Double, zoom: Double, padding: DoubleArray?) =
        moveTo(LatLng(lat, lon), zoom, tilt, bearing, padding, 0)

    @Implementation
    fun nativeEaseTo(bearing: Double, lat: Double, lon: Double, durationMs: Long, tilt: Double, zoom: Double, padding: DoubleArray?, easing: Boolean) =
        moveTo(LatLng(lat, lon), zoom, tilt, bearing, padding, durationMs)

    @Implementation
    fun nativeFlyTo(bearing: Double, lat: Double, lon: Double, durationMs: Long, tilt: Double, zoom: Double, padding: DoubleArray?) =
        moveTo(LatLng(lat, lon), zoom, tilt, bearing, padding, durationMs)

    @Implementation
    fun nativeSetZoom(zoom: Double, x: Double, y: Double, durationMs: Long) {
        // the point under the fingers stays where it is
        val focus = nativeLatLngForPixel(x.toFloat(), y.toFloat())
        val (cx, cy) = middle()
        val at = unproject(focus, x - cx, y - cy, zoom.coerceIn(minZoom, maxZoom))
        moveTo(at, zoom, -1.0, -1.0, null, durationMs)
    }

    @Implementation
    fun nativeMoveBy(dx: Double, dy: Double, durationMs: Long) {
        val (cx, cy) = middle()
        moveTo(nativeLatLngForPixel((cx - dx).toFloat(), (cy - dy).toFloat()), -1.0, -1.0, -1.0, null, durationMs)
        if (durationMs == 0L) frame()
    }

    /** During a finger's drag only a drawn frame makes MapLibre call its `OnCameraMoveListener`s. */
    private fun frame() = main.post {
        if (ReflectionHelpers.getField<Boolean>(real, "destroyed")) return@post
        ReflectionHelpers.callInstanceMethod<Unit>(
            real, "onDidFinishRenderingFrame",
            ClassParameter.from(Boolean::class.javaPrimitiveType, true),
            ClassParameter.from(RenderingStats::class.java, RenderingStats()),
        )
    }

    @Implementation
    fun nativeSetBearing(bearing: Double, durationMs: Long) = moveTo(center, -1.0, -1.0, bearing, null, durationMs)

    @Implementation
    fun nativeSetBearingXY(bearing: Double, x: Double, y: Double, durationMs: Long) = nativeSetBearing(bearing, durationMs)

    @Implementation
    fun nativeSetPitch(tilt: Double, durationMs: Long) = moveTo(center, -1.0, tilt, -1.0, null, durationMs)

    @Implementation
    fun nativeGetCameraPosition(): CameraPosition {
        val (top, left, bottom, right) = padding.map { it * ratio }
        return CameraPosition.Builder().target(center).zoom(zoom).tilt(tilt).bearing(bearing).padding(left, top, right, bottom).build()
    }

    @Implementation
    fun nativeGetCameraForLatLngBounds(
        bounds: LatLngBounds, top: Double, left: Double, bottom: Double, right: Double, bearing: Double, tilt: Double,
    ): CameraPosition {
        val (west, north) = world(LatLng(bounds.latitudeNorth, bounds.longitudeWest), 0.0)
        val (east, south) = world(LatLng(bounds.latitudeSouth, bounds.longitudeEast), 0.0)
        val w = max(1.0, width - left - right)
        val h = max(1.0, height - top - bottom)
        val scale = min(w / max(1e-9, east - west), h / max(1e-9, south - north))
        val zoom = log2(scale).coerceIn(minZoom, maxZoom)
        val size = 2.0.pow(zoom)
        // the box in the middle of what the given padding leaves
        val x = (west + east) / 2 * size + (right - left) / 2
        val y = (north + south) / 2 * size + (bottom - top) / 2
        return CameraPosition.Builder().target(latLng(x, y, zoom)).zoom(zoom).tilt(tilt).bearing(bearing).build()
    }

    @Implementation fun nativeGetLatLng(): LatLng = center
    @Implementation fun nativeGetZoom() = zoom
    @Implementation fun nativeGetPitch() = tilt
    @Implementation fun nativeGetBearing() = bearing
    @Implementation fun nativeGetMinZoom() = minZoom
    @Implementation fun nativeGetMaxZoom() = maxZoom
    @Implementation fun nativeGetMaxPitch() = 60.0
    @Implementation fun nativeSetMinZoom(zoom: Double) { minZoom = zoom }
    @Implementation fun nativeSetMaxZoom(zoom: Double) { maxZoom = zoom }

    @Implementation
    fun nativeResizeView(width: Int, height: Int) {
        this.width = width
        this.height = height
    }

    // ---- between the ground and the screen -----------------------------------------------------

    private fun world(at: LatLng, zoom: Double): Pair<Double, Double> {
        val size = 512 * 2.0.pow(zoom)
        val lat = at.latitude.coerceIn(-85.0511, 85.0511) * PI / 180
        return (at.longitude + 180) / 360 * size to (1 - ln(tan(PI / 4 + lat / 2)) / PI) / 2 * size
    }

    private fun latLng(x: Double, y: Double, zoom: Double): LatLng {
        val size = 512 * 2.0.pow(zoom)
        return LatLng((2 * atan(exp(PI * (1 - 2 * y / size))) - PI / 2) * 180 / PI, x / size * 360 - 180)
    }

    /** The pixel of the camera's target: the middle of what the padding leaves. */
    private fun middle(): Pair<Double, Double> {
        val (top, left, bottom, right) = padding
        return (left + width - right) / 2 to (top + height - bottom) / 2
    }

    /** The camera's target when `ground` is to be `dx`, `dy` from the middle at that zoom. */
    private fun unproject(ground: LatLng, dx: Double, dy: Double, zoom: Double): LatLng {
        val (x, y) = world(ground, zoom)
        val (rx, ry) = turned(dx, dy, bearing)
        return latLng(x - rx, y - ry, zoom)
    }

    private fun turned(x: Double, y: Double, degrees: Double): Pair<Double, Double> {
        val a = degrees * PI / 180
        return x * cos(a) - y * sin(a) to x * sin(a) + y * cos(a)
    }

    @Implementation
    fun nativePixelForLatLng(lat: Double, lon: Double): PointF {
        val (x, y) = world(LatLng(lat, lon), zoom)
        val (cx, cy) = world(center, zoom)
        val (dx, dy) = turned(x - cx, y - cy, -bearing)
        val (mx, my) = middle()
        return PointF((mx + dx).toFloat(), (my + dy).toFloat())
    }

    @Implementation
    fun nativeLatLngForPixel(x: Float, y: Float): LatLng {
        val (cx, cy) = world(center, zoom)
        val (mx, my) = middle()
        val (dx, dy) = turned(x - mx, y - my, bearing)
        val at = latLng(cx + dx, cy + dy, zoom)
        // (a wide screen shows more than one world)
        return LatLng(at.latitude, (at.longitude + 180).mod(360.0) - 180)
    }

    @Implementation
    fun nativeLatLngsForPixels(input: DoubleArray, output: DoubleArray, ratio: Float) {
        for (i in input.indices step 2) {
            val at = nativeLatLngForPixel((input[i] / ratio).toFloat(), (input[i + 1] / ratio).toFloat())
            output[i] = at.latitude
            output[i + 1] = at.longitude
        }
    }

    @Implementation
    fun nativePixelsForLatLngs(input: DoubleArray, output: DoubleArray, ratio: Float) {
        for (i in input.indices step 2) {
            val p = nativePixelForLatLng(input[i], input[i + 1])
            output[i] = p.x.toDouble() * ratio
            output[i + 1] = p.y.toDouble() * ratio
        }
    }

    /** The old kind of markers, which MapLibre looks for under every tap: the app has none. */
    @Implementation fun nativeQueryPointAnnotations(rect: RectF) = LongArray(0)
    @Implementation fun nativeQueryShapeAnnotations(rect: RectF) = LongArray(0)

    // ---- style ----------------------------------------------------------------------------------

    @Implementation
    fun nativeSetStyleJson(json: String) {
        this.json = json
        loaded = false
        main.post {
            // (a newer style asked for meanwhile, or the map gone)
            if (this.json !== json || ReflectionHelpers.getField(real, "destroyed")) return@post
            layers.clear()
            sources.clear()
            val style = Json.parseToJsonElement(json).jsonObject
            for ((id, source) in style["sources"]?.jsonObject.orEmpty()) {
                if (source.jsonObject.getValue("type").jsonPrimitive.content == "vector") sources[id] = VectorSource(id, "pmtiles://$id")
            }
            for (element in style["layers"]?.jsonArray.orEmpty()) {
                val layer = element.jsonObject
                val id = layer.getValue("id").jsonPrimitive.content
                val source = layer["source"]?.jsonPrimitive?.content.orEmpty()
                layers += when (val type = layer.getValue("type").jsonPrimitive.content) {
                    "background" -> BackgroundLayer(id)
                    "fill" -> FillLayer(id, source)
                    "line" -> LineLayer(id, source)
                    "symbol" -> SymbolLayer(id, source)
                    "circle" -> CircleLayer(id, source)
                    "raster" -> RasterLayer(id, source)
                    "hillshade" -> HillshadeLayer(id, source)
                    "heatmap" -> HeatmapLayer(id, source)
                    "fill-extrusion" -> FillExtrusionLayer(id, source)
                    else -> error("a layer of type $type")
                }
                if ((layer["layout"]?.jsonObject?.get("visibility") as? JsonPrimitive)?.content == Property.NONE) {
                    layers.last().setProperties(PropertyFactory.visibility(Property.NONE))
                }
            }
            loaded = true
            tell("onDidFinishLoadingStyle")
            tell("onDidFinishLoadingMap")
            idle()
        }
    }

    /** The map has drawn what there is to draw. */
    private fun idle() = main.post { if (loaded && arrival == null && !ReflectionHelpers.getField<Boolean>(real, "destroyed")) tell("onDidBecomeIdle") }

    @Implementation fun nativeGetStyleJson() = json
    @Implementation fun nativeIsFullyLoaded() = loaded
    @Implementation fun nativeGetLayers(): Array<Layer> = layers.toTypedArray()
    @Implementation fun nativeGetLayer(id: String): Layer? = layers.firstOrNull { it.id == id }
    @Implementation fun nativeGetSources(): Array<Source> = sources.values.toTypedArray()
    @Implementation fun nativeGetSource(id: String): Source? = sources[id]

    private fun add(ptr: Long, index: Int) {
        val layer = Peers.layer(ptr)
        if (nativeGetLayer(layer.id) != null) throw CannotAddLayerException("Layer ${layer.id} already exists")
        layers.add(index, layer)
    }

    private fun indexOf(id: String) = layers.indexOfFirst { it.id == id }.also { if (it < 0) throw CannotAddLayerException("No layer $id") }

    @Implementation fun nativeAddLayer(ptr: Long, below: String?) = add(ptr, if (below == null) layers.size else indexOf(below))
    @Implementation fun nativeAddLayerAbove(ptr: Long, above: String) = add(ptr, indexOf(above) + 1)
    @Implementation fun nativeAddLayerAt(ptr: Long, index: Int) = add(ptr, index)
    @Implementation fun nativeRemoveLayer(ptr: Long) = layers.remove(Peers.layer(ptr))
    @Implementation fun nativeRemoveLayerAt(index: Int) = index in layers.indices && layers.removeAt(index).let { true }

    @Implementation
    fun nativeAddSource(source: Source, ptr: Long) {
        val id = Peers.id(ptr)
        if (id in sources) throw CannotAddSourceException("Source $id already exists")
        sources[id] = source
    }

    @Implementation
    fun nativeRemoveSource(source: Source, ptr: Long) = sources.remove(Peers.id(ptr)) != null

    companion object {
        @Resetter
        @JvmStatic
        fun reset() {
            Peers.clear()
            // it holds the context of the test before
            ReflectionHelpers.setStaticField(FileSource::class.java, "INSTANCE", null)
        }
    }
}

/** Draws nothing on a plain view, and says at once that its surface is there. */
internal class NoRenderer(context: Context, onSurfaceCreated: Runnable) : MapRenderer(context, null) {
    private val view = View(context)
    private val main = Handler(Looper.getMainLooper())
    private var mode = RenderingRefreshMode.WHEN_DIRTY
    /** How many frames a second the app allows. */
    var maximumFps = Int.MAX_VALUE
        private set

    init {
        main.post(onSurfaceCreated)
    }

    override fun getView() = view
    override fun requestRender() = Unit
    override fun queueEvent(event: Runnable) { main.post(event) }
    override fun waitForEmpty() = Unit
    override fun setRenderingRefreshMode(mode: RenderingRefreshMode) { this.mode = mode }
    override fun getRenderingRefreshMode() = mode
    override fun setMaximumFps(maximumFps: Int) { this.maximumFps = maximumFps }
}

@Implements(MapRenderer::class, isInAndroidSdk = false)
class ShadowMapRenderer {
    companion object {
        @Implementation
        @JvmStatic
        fun create(options: MapLibreMapOptions, context: Context, onSurfaceCreated: Runnable): MapRenderer =
            NoRenderer(context, onSurfaceCreated)
    }
}

@Implements(Layer::class, isInAndroidSdk = false)
open class ShadowLayer {
    @RealObject
    protected lateinit var real: Layer
    private var visibility = Property.VISIBLE

    @Implementation fun nativeGetId() = Peers.id(real.nativePtr)
    @Implementation fun nativeGetVisibility(): Any = visibility

    /** What the app has set, not the style's own values. */
    val paint = HashMap<String, Any?>()

    @Implementation
    fun nativeSetPaintProperty(name: String, value: Any?) {
        paint[name] = value
    }

    @Implementation
    fun nativeSetLayoutProperty(name: String, value: Any?) {
        if (name == "visibility") visibility = value as? String ?: Property.VISIBLE
    }
}

// (`initialize` is each class's own native method)
@Implements(BackgroundLayer::class, isInAndroidSdk = false)
class ShadowBackgroundLayer : ShadowLayer() {
    @Implementation fun initialize(id: String) = Peers.layer(real, id)
}

@Implements(FillLayer::class, isInAndroidSdk = false)
class ShadowFillLayer : ShadowLayer() {
    @Implementation fun initialize(id: String, source: String) = Peers.layer(real, id)
}

@Implements(LineLayer::class, isInAndroidSdk = false)
class ShadowLineLayer : ShadowLayer() {
    @Implementation fun initialize(id: String, source: String) = Peers.layer(real, id)
}

@Implements(SymbolLayer::class, isInAndroidSdk = false)
class ShadowSymbolLayer : ShadowLayer() {
    @Implementation fun initialize(id: String, source: String) = Peers.layer(real, id)
}

@Implements(CircleLayer::class, isInAndroidSdk = false)
class ShadowCircleLayer : ShadowLayer() {
    @Implementation fun initialize(id: String, source: String) = Peers.layer(real, id)
}

@Implements(RasterLayer::class, isInAndroidSdk = false)
class ShadowRasterLayer : ShadowLayer() {
    @Implementation fun initialize(id: String, source: String) = Peers.layer(real, id)
}

@Implements(HillshadeLayer::class, isInAndroidSdk = false)
class ShadowHillshadeLayer : ShadowLayer() {
    @Implementation fun initialize(id: String, source: String) = Peers.layer(real, id)
}

@Implements(HeatmapLayer::class, isInAndroidSdk = false)
class ShadowHeatmapLayer : ShadowLayer() {
    @Implementation fun initialize(id: String, source: String) = Peers.layer(real, id)
}

@Implements(FillExtrusionLayer::class, isInAndroidSdk = false)
class ShadowFillExtrusionLayer : ShadowLayer() {
    @Implementation fun initialize(id: String, source: String) = Peers.layer(real, id)
}

@Implements(LocationIndicatorLayer::class, isInAndroidSdk = false)
class ShadowLocationIndicatorLayer : ShadowLayer() {
    @Implementation fun initialize(id: String) = Peers.layer(real, id)
}

@Implements(Source::class, isInAndroidSdk = false)
open class ShadowSource {
    @RealObject
    protected lateinit var real: Source

    @Implementation fun nativeGetId() = Peers.id(ReflectionHelpers.getField(real, "nativePtr"))
}

@Implements(GeoJsonSource::class, isInAndroidSdk = false)
class ShadowGeoJsonSource : ShadowSource() {
    var shown: FeatureCollection? = null
        private set

    @Implementation fun nativeSetFeatureCollection(features: FeatureCollection?) { shown = features }
    @Implementation fun initialize(id: String, options: Any?) = Peers.source(real, id)
    @Implementation fun querySourceFeatures(filter: Array<Any>?) = emptyArray<Feature>()
}

@Implements(VectorSource::class, isInAndroidSdk = false)
class ShadowVectorSource : ShadowSource() {
    @Implementation fun initialize(id: String, urlOrTiles: Any?) = Peers.source(real, id)
    @Implementation fun querySourceFeatures(layers: Array<String>?, filter: Array<Any>?) = emptyArray<Feature>()
}

@Implements(ImageSource::class, isInAndroidSdk = false)
class ShadowImageSource : ShadowSource() {
    @Implementation fun initialize(id: String, quad: LatLngQuad) = Peers.source(real, id)
}
