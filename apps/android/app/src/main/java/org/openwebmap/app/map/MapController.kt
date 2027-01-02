package org.openwebmap.app.map

import android.content.Context
import android.content.res.AssetManager
import androidx.annotation.DrawableRes
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.toBitmap
import org.openwebmap.app.R
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.driveCamera
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.core.graphics.createBitmap
import androidx.core.graphics.toColorInt
import android.graphics.Paint
import android.graphics.PointF
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import com.google.gson.JsonObject
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.module.http.HttpRequestUtil
import org.openwebmap.app.data.ARCHIVE_TOKEN
import okhttp3.Call
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.location.LocationIndicatorLayer
import org.maplibre.android.location.LocationPropertyFactory.bearing
import org.maplibre.android.location.LocationPropertyFactory.bearingImage
import org.maplibre.android.location.LocationPropertyFactory.location
import org.maplibre.android.location.LocationPropertyFactory.perspectiveCompensation
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.Style
import org.maplibre.android.tile.TileOperation
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.expressions.Expression.eq
import org.maplibre.android.style.expressions.Expression.exponential
import org.maplibre.android.style.expressions.Expression.get
import org.maplibre.android.style.expressions.Expression.interpolate
import org.maplibre.android.style.expressions.Expression.linear
import org.maplibre.android.style.expressions.Expression.literal
import org.maplibre.android.style.expressions.Expression.match
import org.maplibre.android.style.expressions.Expression.stop
import org.maplibre.android.style.expressions.Expression.zoom
import org.maplibre.android.geometry.LatLngQuad
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.FillLayer
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.sources.VectorSource
import org.maplibre.android.style.sources.TileSet
import org.openwebmap.app.core.model.WaymarkedRoute
import org.openwebmap.app.core.model.waymarkedRoutes
import org.openwebmap.app.core.contours.CONTOUR_LAYER
import org.openwebmap.app.core.contours.CONTOUR_MAX_ZOOM
import org.openwebmap.app.core.contours.CONTOUR_MIN_ZOOM
import org.openwebmap.app.core.api.STREET_TILES_MIN_ZOOM
import org.openwebmap.app.core.api.STREET_DOTS_MIN_ZOOM
import org.openwebmap.app.core.api.StreetPicture
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.core.api.AirStation
import org.openwebmap.app.core.model.AIR_COLORS
import org.openwebmap.app.core.model.AIR_SENSOR_COLOR
import org.openwebmap.app.core.model.isOldReading
import org.openwebmap.app.core.model.mapAirStations
import org.openwebmap.app.core.model.SAVED_MIN_ZOOM
import org.openwebmap.app.core.model.ShownPlace
import org.openwebmap.app.core.model.IndoorFeature
import org.openwebmap.app.core.model.Polygons
import org.openwebmap.app.core.model.WARNING_COLORS
import org.openwebmap.app.core.model.directoryPois
import org.openwebmap.app.core.model.farFrom
import org.openwebmap.app.core.model.levelsOf
import org.openwebmap.app.core.model.onLevel
import org.openwebmap.app.core.model.otherFloorPois
import org.maplibre.android.style.layers.RasterLayer
import org.maplibre.android.style.layers.PropertyFactory.rasterFadeDuration
import org.maplibre.android.style.layers.PropertyFactory.rasterOpacity
import org.maplibre.android.style.layers.PropertyFactory.rasterResampling
import org.maplibre.android.style.sources.ImageSource
import org.maplibre.android.style.layers.Layer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory.circleColor
import org.maplibre.android.style.layers.PropertyFactory.circleOpacity
import org.maplibre.android.style.layers.PropertyFactory.circlePitchAlignment
import org.maplibre.android.style.layers.PropertyFactory.circleRadius
import org.maplibre.android.style.layers.PropertyFactory.circleStrokeColor
import org.maplibre.android.style.layers.PropertyFactory.circleStrokeOpacity
import org.maplibre.android.style.layers.PropertyFactory.circleStrokeWidth
import org.maplibre.android.style.layers.PropertyFactory.iconAllowOverlap
import org.maplibre.android.style.layers.PropertyFactory.iconIgnorePlacement
import org.maplibre.android.style.layers.PropertyFactory.iconImage
import org.maplibre.android.style.layers.PropertyFactory.iconPitchAlignment
import org.maplibre.android.style.layers.PropertyFactory.iconRotate
import org.maplibre.android.style.layers.PropertyFactory.iconRotationAlignment
import org.maplibre.android.style.layers.PropertyFactory.lineCap
import org.maplibre.android.style.layers.PropertyFactory.lineColor
import org.maplibre.android.style.layers.PropertyFactory.lineDasharray
import org.maplibre.android.style.layers.PropertyFactory.lineJoin
import org.maplibre.android.style.layers.PropertyFactory.lineOpacity
import org.maplibre.android.style.layers.PropertyFactory.lineWidth
import org.maplibre.android.style.layers.PropertyFactory.visibility
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.layers.TransitionOptions
import org.maplibre.android.style.sources.GeoJsonOptions
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.MultiPolygon
import android.os.Looper
import android.os.Handler
import android.os.SystemClock
import android.view.Choreographer
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.nav.LANDMARK_KINDS
import org.openwebmap.app.core.offline.poisOf
import org.openwebmap.app.core.nav.MapPoi
import org.maplibre.geojson.Polygon
import org.openwebmap.app.core.api.LegKind
import org.openwebmap.app.core.api.TransitLeg
import org.openwebmap.app.core.api.FlowLevel
import org.openwebmap.app.core.api.FlowSegment
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryAt
import org.openwebmap.app.core.geo.servedRegion
import org.openwebmap.app.core.geo.styleWithNamedTiles
import org.openwebmap.app.core.geo.styleForRegion
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.model.CongestionLevel
import org.openwebmap.app.core.model.CongestionSpan
import org.openwebmap.app.core.model.DrawnLayer
import org.openwebmap.app.core.model.DrawnState
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.LayerState
import org.openwebmap.app.core.model.LegendLayer
import org.openwebmap.app.core.model.NO_ANSWER_MS
import org.openwebmap.app.core.model.STREET_COLOR
import org.openwebmap.app.core.model.parseLegends
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.shields.shieldCountriesAround
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.pow
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.tan

/** Placeholders of the exported styles (apps/web/scripts/export-native-style.ts). */
internal const val STYLE_ORIGIN = "https://owm.invalid"
private val SPRITE_URL = Regex("${Regex.escape(STYLE_ORIGIN)}/map-sprites/[0-9a-f]+/")
private val templates = StyleTemplates()

/**
 * Both renderers use the same style, with different URLs for the bundled fonts and sprites.
 * `localShields`: null for the shields' own tiles, else the countries to work them out for.
 */
internal fun AssetManager.baseStyle(kind: MapStyleKind, layers: MapLayers, localShields: List<String>?): String =
    styleForRegion(
        templates.get(kind.asset, layers, localShields) { name ->
            open("style/$name.json").bufferedReader().use { it.readText() }
        },
        servedRegion.value,
    )

/** The server's tile archives in a style (`pmtiles://https://…/tiles/basemap.pmtiles"`). */
private val ARCHIVE_URL = Regex("pmtiles://(https?://[^\"?]+\\.pmtiles)\"")

/**
 * Names the build of each of the server's archives in its URL (`basemap.pmtiles?v=<token>`), so
 * that MapLibre caches each build apart (see `ArchiveVersions`). A region's file stays as it is.
 */
internal fun withArchiveTokens(json: String, token: (String) -> String): String =
    ARCHIVE_URL.replace(json) { m ->
        val url = m.groupValues[1]
        "pmtiles://$url?$ARCHIVE_TOKEN=${token(url)}\""
    }

/** Layer that our overlays (traffic, routes) are inserted below, so labels stay readable. */
internal const val LABELS_START_LAYER = "water_waterway_label"
internal const val BUILDINGS_3D_LAYER = "owm-buildings-3d"
internal const val SRC_OVERLAYS = "owm-overlays"

/** The name of the street photos' legend: folded once a photo was opened from the map. */
internal const val STREET_LEGEND = "street-photos"

/** The street photos' coverage (Panoramax through the places service). */
private const val SRC_STREET = "owm-street-photos"
private const val SRC_VIEWPOINTS = "owm-street-viewpoints"
private const val LAYER_STREET_SEQUENCES = "owm-street-sequences"
private const val LAYER_STREET_HIT = "owm-street-hit"
private const val LAYER_STREET_PICTURES = "owm-street-pictures"
private val STREET_LAYERS = listOf(LAYER_STREET_PICTURES, LAYER_STREET_HIT, LAYER_STREET_SEQUENCES)

/** Contour lines computed from the terrain tiles (web: map/contours.ts, style.ts `contourLayers`). */
private const val SRC_CONTOURS = "owm-contours"
private const val LAYER_CONTOUR_LINES = "owm-contour-lines"
private const val LAYER_CONTOUR_LABELS = "owm-contour-labels"

/** The basemap's vector source in our styles (its POIs are the landmarks at turns). */
internal const val SRC_BASEMAP = "protomaps"
private val INDOOR_LAYERS = listOf("owm-indoor-fill", "owm-indoor-line", "owm-indoor-labels")
/** All floors' rooms, invisible: which floors are drawn where (web: INDOOR_HIT_LAYER). */
private const val INDOOR_HIT_LAYER = "owm-indoor-hit"
/** Dims the map under the indoor layers off the ground floor (web: INDOOR_DIM_LAYER). */
private const val INDOOR_DIM_LAYER = "owm-indoor-dim"
private const val POI_LAYER = "pois"
/** The offices and healthcare places the basemap leaves out (web: basemap/pois.ts EXTRA_POI_LAYER). */
private const val EXTRA_POI_LAYER = "pois_extra"
private val POI_LAYERS = arrayOf(POI_LAYER, EXTRA_POI_LAYER)
internal val TRANSIT_LINE_LAYERS = arrayOf("owm-pt-urban", "owm-pt-rail", "owm-pt-bus", "owm-pt-ferry")

/** The indoor maps begin here (the style's minzoom of their layers). */
const val INDOOR_MIN_ZOOM = 17.0

/** Tilted beyond this = 3D: buildings stand up. */
private const val TILT_3D = 20.0

/** How far the 3D button tilts (web: VIEW_3D_PITCH, 61°; MapLibre Native stops at 60°). */
private const val VIEW_3D_TILT = 60.0

private const val SRC_FLOW = "owm-flow"
private const val LAYER_FLOW_CASING = "owm-flow-casing"
private const val SRC_EVENTS = "owm-events"
private const val SRC_ROUTES = "owm-routes"
private const val SRC_TURN = "owm-turn-arrow"
private const val SRC_ROUTE_TRAFFIC = "owm-route-traffic"
/** While navigating, the part of the route already driven: over the route and its traffic. */
private const val SRC_ROUTE_TRAVELED = "owm-route-traveled"
/** Dots from where the route ends to the place itself, where no way of the trip leads there. */
private const val SRC_ROUTE_GAP = "owm-route-gap"
private const val SRC_ROUTE_PREFIX = "owm-route-prefix"
private const val SRC_TRANSIT = "owm-transit"
private const val SRC_MARKERS = "owm-markers"
private const val SRC_SAVED = "owm-saved"
private const val SRC_SKETCH = "owm-sketch"
private const val SRC_ME = "owm-me"
private const val LAYER_ME_DOT = "owm-me-dot"
private const val LAYER_ME_CONE = "owm-me-cone"
private const val SRC_RADAR = "owm-radar"
private const val SRC_RADAR_AROUND = "owm-radar-around"
private const val SRC_AIR = "owm-air"
private const val LAYER_AIR = "owm-air-stations"
private const val SRC_WARNINGS = "owm-warnings"
private const val SRC_WARNING_GAPS = "owm-warnings-gaps"
/** The area as published, of the warnings that were tapped. */
private const val SRC_WARNINGS_EXACT = "owm-warnings-exact"
private const val LAYER_WARNING_EDGES = "owm-warnings-edges"
private const val LAYER_RADAR = "owm-radar"
private const val LAYER_RADAR_AROUND = "owm-radar-around"

/**
 * One frame of the rain radar: an image over DWD's area, and a coarser one of the rest of Europe
 * `around` it (web: weather/RadarLayer.tsx).
 */
data class RadarImage(val url: String, val bounds: BBox, val minZoom: Float, val around: RadarImage? = null)
private const val IMG_CONE = "owm-me-cone"

/** The way to the vehicle before the camera rides along with it: over before the next position comes. */
private const val CATCH_UP_MS = 600

/** The least time for the way to a position that comes shortly before that is over. */
private const val SOON_MS = 200

/** Farther than the map shows. */
private const val FAR_M = 200.0

/** While riding the driven line grows this often (it is laid out anew each time), and new padding takes this long. */
private const val DRIVEN_EVERY_MS = 200L
private const val PADDING_MS = 250.0
private const val IMG_SIGNAL = "owm-sketch-signal"
/**
 * The transit layer's badge (the style's `owm-pt-badge`): pixel ratio 2, the SDF falling over
 * 8 px as MapLibre expects, but only 2 px of it around the box: the whole image is fitted to the
 * text (no content box on Android, see addOverlays), so the box must nearly fill it.
 */
private const val IMG_TRANSIT_BADGE = "owm-pt-badge"
private const val TB_RATIO = 2f
private const val TB_SDF = 8 * TB_RATIO
private const val TB_MARGIN = 2 * TB_RATIO
private const val TB_W = 24 * TB_RATIO + 2 * TB_MARGIN
private const val TB_H = 18 * TB_RATIO + 2 * TB_MARGIN

/** Layers a tap is checked against, most specific first. */
const val LAYER_EVENT_POINTS = "owm-event-points"
const val LAYER_EVENT_POINTS_MINOR = "owm-event-points-minor"
const val LAYER_EVENT_LINES = "owm-event-lines"
const val LAYER_ROUTE_ALT = "owm-route-alt"
const val LAYER_MARKERS = "owm-markers"
const val LAYER_SAVED = "owm-saved"
const val LAYER_SAVED_NAMES = "owm-saved-names"

// The turn banner already names the street. Keep its arrow legible on
// the road and put the names back when looking around (web: driving3d).
private val GUIDANCE_HIDE = arrayOf(
    "address_label", "roads_labels_minor", "roads_labels_major", "roads_oneway",
    "roads_shields", "roads_shields_1", "roads_shields_2", "roads_shields_3", "places_subplace",
)

/** The labels of towns, parts of them, regions and countries (as the web app's PLACE_LABELS). */
private val PLACE_LABELS = arrayOf("places_locality", "places_subplace", "places_region", "places_country")

/**
 * Starts MapLibre for a map view (the phone's or the car's), with its requests under the same
 * rule as ours: only to the configured server, no redirects (`AppContainer.mapHttp`).
 */
fun startMapLibre(context: Context, client: Call.Factory) {
    MapLibre.getInstance(context.applicationContext)
    HttpRequestUtil.setOkHttpClient(client)
}

/** The exported styles (assets/style); satellite shows the light or dark map below zoom 5. */
enum class MapStyleKind(val asset: String) { LIGHT("light"), DARK("dark"), SATELLITE("satellite"), SATELLITE_DARK("satellite-dark") }

/** A start, stop or destination pin under a finger: what the trip calls it and its role. */
data class WaypointHit(val id: String, val role: String)

/** The pins a finger can move (web: Markers.tsx, draggable in the directions view). */
private val DRAGGABLE_ROLES = setOf("start", "stop", "destination")

/** What a tap on the map hit. */
sealed interface MapTap {
    data object MyLocation : MapTap
    data class Event(val id: String) : MapTap
    data class AlternativeRoute(val index: Int) : MapTap
    /** `kind`: what the basemap says it is ("train_station", "cafe"), if it does. */
    /** `overture`: a place from Overture Maps, its source (core/place/Overture.kt). */
    data class Poi(val name: String, val at: LngLat, val kind: String? = null, val overture: String? = null) : MapTap
    data class Marker(val placeId: String) : MapTap
    /** One of the user's saved places. */
    data class Saved(val placeId: String) : MapTap
    /** The name of a town (or region, country) on the map. */
    data class Label(val name: String, val at: LngLat) : MapTap
    /** A sequence line searches nearby. A dot already has the exact picture and its gateway. */
    data object StreetPhoto : MapTap
    data class Viewpoint(val picture: StreetPicture, val server: String) : MapTap
    /** A station of the air quality layer, by its `AirStation.id`. */
    data class Air(val stationId: String) : MapTap
    /** Hiking or cycling routes (web: RoutePopups.tsx). */
    data class Routes(val routes: List<WaymarkedRoute>, val at: LngLat) : MapTap
    data object Nothing : MapTap
}

enum class NavigationIcon(@DrawableRes val drawable: Int) {
    CAR(R.drawable.nav_car),
    MOTORCYCLE(R.drawable.nav_motorcycle),
    MOPED(R.drawable.nav_moped),
    TRUCK(R.drawable.nav_truck),
    BIKE(R.drawable.nav_bike),
    WALK(R.drawable.nav_walk),
    WHEELCHAIR(R.drawable.nav_wheelchair),
    ;

    val image = "owm-nav-$name"
}

/** The position dot, or a travel icon during navigation. Heading is the phone's compass beam. */
data class MePuck(
    val at: LngLat,
    val accuracyM: Double?,
    val bearing: Double?,
    val heading: Double? = null,
    val icon: NavigationIcon? = null,
) {
    /** The radius of the circle around the dot; null: too precise for one to show, or navigating. */
    val circleM: Double? get() = accuracyM?.takeIf { it > 15 && bearing == null }
}

fun NavState.navigationPuck(heading: Double? = null): MePuck? {
    val at = position ?: return null
    val icon = when (route.mode) {
        TravelMode.CAR -> when (options.vehicle) {
            Vehicle.CAR -> NavigationIcon.CAR
            Vehicle.MOTORCYCLE -> NavigationIcon.MOTORCYCLE
            Vehicle.SCOOTER -> NavigationIcon.MOPED
            Vehicle.TRUCK -> NavigationIcon.TRUCK
        }
        TravelMode.BIKE -> NavigationIcon.BIKE
        TravelMode.WALK -> if (options.wheelchair) NavigationIcon.WHEELCHAIR else NavigationIcon.WALK
    }
    // Turning the phone moves the compass beam independently of the direction of travel.
    val compass = heading?.takeIf { route.mode == TravelMode.WALK }
    return MePuck(at, null, progress?.bearingDeg ?: fix?.bearingDeg ?: 0.0, compass, icon)
}

/** Convert the fix time to the frame clock once, also for simulated fixes with no timestamp. */
internal fun Fix?.rideTimeMs(): Long {
    val now = SystemClock.elapsedRealtime()
    return SystemClock.uptimeMillis() - (now - (this?.elapsedMs ?: now)).coerceAtLeast(0)
}

/** What the phone and Android Auto follow, even when the nearest point stays at a missed turn. */
internal fun NavState.rideView(takenMs: Long, missedTurn: MissedTurn, northUp: Boolean, tilted: Boolean): RideView? {
    val at = position ?: return null
    // A simulated drive is faster than its displayed speed. Use the distance between its fixes instead.
    val speed = fix?.speedMps?.takeUnless { simulated }
    val course = fix?.bearingDeg?.takeIf { (speed ?: 0.0) >= 3 }
    val snap = progress?.takeIf { it.onRoute }?.snap?.takeUnless { fix != null && missedTurn.at(fix.lngLat, it, route.shape, course) }
    val camera = driveCamera(tilted)
    return RideView(
        if (snap == null && fix != null) fix.lngLat else at,
        course?.takeIf { snap == null } ?: progress?.bearingDeg ?: fix?.bearingDeg, northUp,
        camera.zoom, camera.tilt, snap, takenMs, speed, course, tunnelRide.takeIf { snap != null },
    )
}

/**
 * Our layers on a MapLibre map: live traffic, routes, markers and the position. Used by the
 * phone's map and the car's. Everything set here survives a style change (light/dark,
 * satellite): the data is kept and put back when the new style has loaded.
 */
class MapController(
    private val context: Context,
    val map: MapLibreMap,
    private val archives: ArchiveVersions,
    /** Draws the vehicle while the camera rides along, on the phone and the car's display. */
    private val vehicle: VehicleView? = null,
) {
    private val scope = MainScope()
    private var preparing: Job? = null
    private var style: Style? = null
    private val overlays = HashMap<String, MapOverlay>()
    private var styleKey: String? = null
    // The same key can be selected again before MapLibre delivers an older callback.
    private var styleRequest = 0L
    private var styleLayers = MapLayers()
    val firstStyle = CompletableDeferred<Unit>()
    /** The last `setStyle`, again when a tile archive on the server has a new build. */
    private var restyle: (() -> Unit)? = null
    private val onArchiveChange: () -> Unit = { mainHandler.post { restyle?.invoke() } }
    /** A newer style than `style` is on its way (MapLibre refuses questions to the old one). */
    private var styleLoading = false

    /** The language the map's labels are in: a tapped place is called what the map calls it. */
    private var labelLanguage: String? = null

    private var flow: List<FlowSegment> = emptyList()
    private var events: List<TrafficEvent> = emptyList()
    private var routes: List<Route> = emptyList()
    private var turn: List<LngLat> = emptyList()
    private var routeGaps: List<List<LngLat>> = emptyList()
    private var transitLegs: List<TransitLeg> = emptyList()
    private var selectedRoute = 0
    private var congestion: List<CongestionSpan> = emptyList()
    private val traveled = TraveledLine()
    private var markers: List<Pair<Place, String>> = emptyList()
    /** A pin being moved by a finger, where it is now (until the trip says where it is). */
    private var dragged: Pair<WaypointHit, LngLat>? = null
    private var sketch: List<Sketch> = emptyList()
    private var me: MePuck? = null
    private var beam: LocationIndicatorLayer? = null
    private val navigationIcons = HashSet<NavigationIcon>()
    private var saved: List<ShownPlace> = emptyList()
    private var savedAnyZoom = false
    /** The emojis this style has an image of. */
    private val savedIcons = HashSet<String>()
    private var trafficVisible = true
    private var backdropShown = false
    private var buildingsShown = false
    private var cutaway = false
    private var groundAllowed = false
    private var groundShown = false
    private var groundOnline = false
    /** The countries whose shields the style works out itself; null: it reads them from tiles. */
    private var shieldsFor: List<String>? = null

    init {
        map.uiSettings.apply {
            isLogoEnabled = false
            // credits are in the app's "About": the map has no room for a second line of them
            isAttributionEnabled = false
            isCompassEnabled = false
            isTiltGesturesEnabled = true
        }
        syncMinZoom()
        map.setMaxZoomPreference(19.5)
        map.addOnCameraIdleListener {
            rested = restCounts()
            if (rested) {
                writeForecast()
                syncBackdrop()
                syncBuildings()
                syncShields()
                lookDue = true
                lookAtLayers(rested = false)
            }
        }
        archives.onChange(onArchiveChange)
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val buildingParts = BuildingParts3d(map)

    /**
     * The map has drawn everything it has asked for, the tiles that came after the camera
     * stopped included (the MapView's "did become idle"): buildings with parts are looked for
     * again while they stand up (web: `trackBuildingParts`, on "idle" after new tiles).
     */
    fun onMapIdle() {
        // (idle comes after every frame that leaves nothing to do: a compass turn draws one, too)
        if (lookDue) lookAtLayers(rested = true)
        // a newer style is loading: this one's layers can't be asked any more
        if (buildingsShown && !styleLoading) buildingParts.onIdle(style ?: return)
    }

    // ---- why a layer of tiles shows nothing (core/model/LayerState.kt) ---------------------------

    /** What the style's layers mean, by their names in [MapLayers]; empty until the first style. */
    var legends: Map<String, LegendLayer> = emptyMap()
        private set
    private val drawnStates = LinkedHashMap<String, DrawnState>()
    @Volatile private var watchedSources: Set<String> = emptySet()
    private var lookPending = false
    private var retries = 0
    /** Something has changed since the last look at a map at rest: the view, the layers, their tiles. */
    private var lookDue = false
    /** Those whose first tile is waited for. */
    private val timed = HashSet<DrawnState>()
    private val _layerStates = MutableStateFlow<Map<String, LayerState?>>(emptyMap())
    /** The layers of tiles that are on, each with its state (null: drawn in view). */
    val layerStates: StateFlow<Map<String, LayerState?>> = _layerStates.asStateFlow()

    /** Another set of layers than before; `fresh`: a new style, which loads all of them anew. */
    private fun syncLayerStates(fresh: Boolean = false) {
        val wanted = buildMap {
            for (id in styleLayers.styleGroups) legends[id]?.let { put(id, it.drawn) }
            if (contourTiles != null) legends["contours"]?.let { put("contours", it.drawn) }
            if (streetServer != null) put(STREET_LEGEND, DrawnLayer(SRC_STREET, listOf(LAYER_STREET_SEQUENCES), STREET_TILES_MIN_ZOOM.toDouble()))
        }
        if (fresh) drawnStates.clear()
        drawnStates.keys.retainAll(wanted.keys)
        for ((id, layer) in wanted) drawnStates.getOrPut(id) { DrawnState(layer) }
        watchedSources = wanted.values.mapTo(HashSet()) { it.source }
        lookDue = true
        lookAtLayers(rested = false)
    }

    private fun lookAtLayers(rested: Boolean) {
        val loaded = style.takeUnless { styleLoading } ?: return
        // (on the way the map moves with every frame, and no legend is shown)
        if (path?.moving == true) return
        if (rested) lookDue = false
        val zoom = map.cameraPosition.zoom
        for (layer in drawnStates.values) {
            layer.look(zoom, rested, { anythingDrawn(loaded, layer.layer.layers) }) {
                countryAt(center)?.let { it in servedRegion.value.countries } ?: true
            }
        }
        publishLayerStates()
    }

    private fun publishLayerStates() {
        _layerStates.value = drawnStates.mapValues { it.value.state }
        for (layer in drawnStates.values) if (layer.waiting && timed.add(layer)) {
            mainHandler.postDelayed({
                timed -= layer
                layer.onNoAnswer()
                if (layer in drawnStates.values) publishLayerStates()
            }, NO_ANSWER_MS)
        }
    }

    /** The middle first: a town at zoom 12 has thousands of transit lines, each made an object. */
    private fun anythingDrawn(style: Style, layers: List<String>): Boolean {
        val ids = layers.filter { style.getLayer(it) != null }.toTypedArray()
        if (ids.isEmpty()) return false
        val near = 50 * context.resources.displayMetrics.density
        val middle = RectF(map.width / 2 - near, map.height / 2 - near, map.width / 2 + near, map.height / 2 + near)
        return map.queryRenderedFeatures(middle, *ids).isNotEmpty() ||
            map.queryRenderedFeatures(RectF(0f, 0f, map.width, map.height), *ids).isNotEmpty()
    }

    /**
     * "Try again" adds to the layers' addresses ("&again=1"). A new style alone doesn't do it:
     * MapLibre keeps the tiles of a source that is the same in both, those that failed as well.
     */
    private var again = ""

    /** "Try again", for all layers of tiles. The base map stays as it is. */
    fun retryLayers() {
        again = "&again=${++retries}"
        styleKey = null
        restyle?.invoke()
    }

    /** The camera sets off. */
    fun onMoveStarted() {
        for (layer in drawnStates.values) layer.onMove()
    }

    /** The MapView's tile actions, on MapLibre's own threads. */
    fun onTileAction(op: TileOperation, x: Int, y: Int, z: Int, source: String) {
        if (source !in watchedSources) return
        val tile = "$z/$x/$y"
        val tell: DrawnState.() -> Unit = when (op) {
            // (the cache is asked once, for a new tile)
            TileOperation.RequestedFromCache, TileOperation.RequestedFromNetwork -> ({ onTileAsked(tile, op == TileOperation.RequestedFromCache) })
            TileOperation.LoadFromCache, TileOperation.LoadFromNetwork, TileOperation.EndParse -> ({ onTileLoaded(tile) })
            TileOperation.Error -> ({ onTileFailed(tile) })
            else -> return
        }
        mainHandler.post {
            for (layer in drawnStates.values) if (layer.layer.source == source) layer.tell()
            lookDue = true
            publishLayerStates()
            // while the map never rests (tiles far off still load), what is drawn already counts
            if (!lookPending && op == TileOperation.EndParse && _layerStates.value.containsValue(LayerState.Loading)) {
                lookPending = true
                mainHandler.postDelayed({ lookPending = false; lookAtLayers(rested = false) }, 300)
            }
        }
    }

    /** The MapView's "did finish rendering a frame". */
    fun onMapFrame(fully: Boolean) {
        if (buildingsShown && !styleLoading) buildingParts.onFrame(style ?: return, fully)
    }

    /** The MapView's "will start rendering": MapLibre has a new renderer. */
    fun onNewRenderer() = buildingParts.onNewRenderer(style.takeUnless { styleLoading })

    /** The map is going away. */
    fun destroy() {
        archives.removeListener(onArchiveChange)
        scope.cancel()
        path = null
        frames.removeFrameCallback(onFrame)
        restyle = null
        styleKey = null
        styleRequest++
        overlays.clear()
        drawnStates.clear()
        style = null
        buildingParts.stop()
    }

    /**
     * Loads the style for a server, look and label language. A connection change can
     * switch ground colours on or off without replacing the style.
     */
    fun setStyle(
        kind: MapStyleKind, serverUrl: String, language: String, offlineMap: String? = null,
        layers: MapLayers = MapLayers(), offline: Boolean = false,
    ) {
        // (the street photos, contours, air quality and weather warnings are our own layers, not the style's: no reload for them)
        restyle = { setStyle(kind, serverUrl, language, offlineMap, layers, offline) }
        // A signal drop alone must leave the map and guidance overlays in place.
        // A different region file or a failed shield archive still needs a new style.
        val missingShields = offlineMap == null && archives.useLocalShields(serverUrl)
        val region = servedRegion.value.boxes to servedRegion.value.tiles
        syncMinZoom()
        val key = "$region|$kind|$serverUrl|$language|$offlineMap|$missingShields|${layers.styleSelection}|${archives.generation}"
        val online = !offline && offlineMap == null && serverUrl.isNotEmpty()
        val networkChanged = groundOnline != online
        groundOnline = online
        if (key == styleKey) {
            if (networkChanged) syncBuildings()
            return
        }
        // When opening offline, draw the signs from the roads in the cache or download.
        val localShields = if (offline || offlineMap != null || missingShields) shieldCountriesAround(center, style?.let { visibleBounds }) else null
        shieldsFor = localShields
        preparing?.cancel()
        val request = ++styleRequest
        styleKey = key
        styleLoading = true
        buildingParts.stop()
        styleKind = kind
        labelLanguage = language
        overlays.clear()
        style = null
        // MapLibre asks for nothing while Android reports no network. A server on this device
        // (or forwarded to it with `adb reverse`) is reachable all the same: the phone's
        // connectivity says nothing about it.
        val host = runCatching { java.net.URI(serverUrl).host }.getOrNull()
        MapLibre.setConnected(if (host == "localhost" || host == "127.0.0.1") true else null)
        // Reading the assets and building JSON can take several frames, particularly with a
        // region's local shield expressions. Only MapLibre calls belong on the main thread.
        val again = again
        preparing = scope.launch {
            val (json, keys) = withContext(Dispatchers.IO) {
                prepareStyle(kind, serverUrl, language, offlineMap, layers, localShields, again) to
                    legends.ifEmpty { parseLegends(context.assets.open("style/legend.json").bufferedReader().use { it.readText() }) }
            }
            legends = keys
            map.setStyle(Style.Builder().fromJson(json)) ready@{ loaded ->
                // A later setStyle won, or the map went away.
                if (request != styleRequest) return@ready
                style = loaded
                styleLoading = false
                firstStyle.complete(Unit)
                styleLayers = layers
                // Only hiking and cycling have data below z15 in overlays.pmtiles.
                // The normal four-level prefetch would download routes and junctions
                // that can't supply any of the POIs or rooms drawn here.
                if (!layers.hiking && !layers.cycling) {
                    loaded.getSource(SRC_OVERLAYS)?.prefetchZoomDelta = 0
                }
                // Both groups start hidden in every export.
                backdropShown = false
                buildingsShown = false
                cutaway = false
                groundShown = false
                loaded.getSource("owm-imagery")?.takeIf { loaded.getLayer("owm-ground") != null }?.prefetchZoomDelta = 0
                buildingParts.onNewStyle()
                addOverlays(loaded)
                syncTurn(loaded)
                poisFilters = emptyMap()
                poisFiltered = false
                if (layers.indoor) syncIndoor(loaded)
                if (radar != null) syncRadar(loaded)
                if (airStations != null) syncAir(loaded)
                if (warnings != null) syncWarnings(loaded)
                if (forecast != null) syncForecast(loaded)
                if (streetServer != null) syncStreetPhotos(loaded)
                if (contourTiles != null) syncContours(loaded)
                syncLayerStates(fresh = true)
                syncBackdrop()
                syncBuildings()
                syncShields()
            }
        }
    }

    private fun prepareStyle(
        kind: MapStyleKind, serverUrl: String, language: String, offlineMap: String?, layers: MapLayers, localShields: List<String>?, again: String,
    ): String {
        var json = context.assets.baseStyle(kind, layers, localShields)
            // The sprite always from the app: the one its styles were exported with. The server
            // keeps only its current version (the folder is the sprite's content hash).
            .replace(SPRITE_URL, "asset://offline/sprites/")
        if (offlineMap != null) {
            // The region's map comes from its file. The world overview stays with the server.
            json = json.replace("pmtiles://$STYLE_ORIGIN/tiles/basemap.pmtiles", "pmtiles://file://$offlineMap")
            // Older regions predate the optional overlay of extra POIs.
            val pois = poisOf(offlineMap)
            if (java.io.File(pois).isFile) {
                json = json.replace("pmtiles://$STYLE_ORIGIN/tiles/overlays.pmtiles", "pmtiles://file://$pois")
            }
        }
        json = styleWithNamedTiles(json, STYLE_ORIGIN, servedRegion.value.tiles, again)
            .replace(STYLE_ORIGIN, serverUrl.ifEmpty { STYLE_ORIGIN })
            .replace(STYLE_LANG, "name:$language")
        return if (serverUrl.isNotEmpty()) withArchiveTokens(json) { archives.token(it) + if (it.endsWith("/basemap.pmtiles")) "" else again } else json
    }

    // ---- landmarks at turns (web: Navigation.tsx `useLandmark`) -------------------------------

    /**
     * The named POIs of a landmark kind within `radiusM` of `at`, of the tiles loaded: the
     * basemap's and ours (`pois_extra`: pharmacies and hospitals tagged only `healthcare=*`),
     * both in a source layer called "pois".
     */
    fun poisNear(at: LngLat, radiusM: Double): List<MapPoi> {
        val loaded = style ?: return emptyList()
        // not the places from Overture Maps (web: LANDMARK_FILTER): no mapper has seen them
        val kinds = Expression.all(
            match(get("kind"), literal(false), *LANDMARK_KINDS.map { stop(it, true) }.toTypedArray()),
            Expression.not(Expression.has("overture")),
        )
        val features = listOf(SRC_BASEMAP, SRC_OVERLAYS).flatMap { id ->
            loaded.getSourceAs<VectorSource>(id)?.querySourceFeatures(arrayOf("pois"), kinds).orEmpty()
        }
        return features.mapNotNull { f ->
            val p = f.geometry() as? Point ?: return@mapNotNull null
            val spot = LngLat(p.longitude(), p.latitude())
            if (distanceM(spot, at) > radiusM) return@mapNotNull null
            val name = poiLabel(f.properties(), labelLanguage) ?: return@mapNotNull null
            MapPoi(name, poiText(f.properties(), "kind").orEmpty(), spot)
        }
    }

    // ---- indoor maps (web: IndoorLevels) ----------------------------------------------------

    private var indoorLevel: String? = null
    private var indoorFilter = ""
    /** Several floors in view, a picker up: off the ground floor the map underneath recedes. */
    private var indoorPicking = false
    /** POIs on other floors, by layer (the two sources encode OSM IDs differently). */
    private var indoorHidden = emptyMap<String, String>()
    /** The POI layers' filters as the style came (the public transport map's included). */
    private var poisFilters: Map<String, Expression?> = emptyMap()
    /** The POI layers' filters are ours now (the style's own until there is something to hide). */
    private var poisFiltered = false
    /** Named rooms of the tiles loaded since a building came into view, by name, level, shape. */
    private val seenRooms = LinkedHashMap<String, IndoorFeature>()
    /** All loaded level tags for drawing during a pan, and nearby named rooms for POIs. */
    class IndoorTiles(val tags: Set<String> = emptySet(), val rooms: List<IndoorFeature> = emptyList())
    private var loadedIndoor = IndoorTiles()

    /**
     * The levels of the indoor maps drawn in `free` (the map no panel covers, in pixels),
     * lowest first, zoomed in far enough.
     */
    fun indoorLevels(free: RectF): List<String> {
        // (an empty box is not "nothing" to queryRenderedFeatures: the pixel at its corner)
        if (free.isEmpty || map.cameraPosition.zoom < INDOOR_MIN_ZOOM || style?.getLayer(INDOOR_HIT_LAYER) == null) return emptyList()
        // the tiles stop at z15, about a kilometre across: the floors are those drawn in view,
        // not under the panels (the hit layer has all of them)
        return levelsOf(map.queryRenderedFeatures(free, INDOOR_HIT_LAYER).mapTo(mutableSetOf()) { levelText(it.getProperty("level")) })
    }

    /**
     * The named rooms of the tiles loaded while a building is in view, in view or not (for the
     * POIs on other floors). The same list until that changes: a new POI filter lays out the
     * basemap's tiles again. Those more than a couple of kilometres away go (the filter would
     * carry every building passed at this zoom).
     */
    fun indoorTiles(): IndoorTiles {
        val source = style?.getSourceAs<VectorSource>(SRC_OVERLAYS) ?: return loadedIndoor
        val tags = mutableSetOf<String>()
        val at = center
        var changed = seenRooms.values.removeAll { farFrom(it.polygons, at) }
        for (f in source.querySourceFeatures(arrayOf("indoor"), null)) {
            val level = levelText(f.getProperty("level"))
            tags.add(level)
            if (f.getStringProperty("indoor") != "room") continue
            val name = (f.getProperty("name") as? com.google.gson.JsonPrimitive)?.takeIf { it.isString }?.asString
            val geometry = f.geometry()
            if (name.isNullOrEmpty() || geometry == null) continue
            val outer = when (geometry) {
                is Polygon -> geometry.coordinates().firstOrNull()
                is MultiPolygon -> geometry.coordinates().firstOrNull()?.firstOrNull()
                else -> null
            } ?: continue
            val corner = outer.firstOrNull() ?: continue
            // a room's part in a tile, by its first corner and size: known ones aren't converted
            // again each poll
            val key = "$name|$level|${corner.longitude()},${corner.latitude()}|${outer.size}"
            if (key in seenRooms) continue
            val polygons = if (geometry is Polygon) listOf(rings(geometry.coordinates())) else (geometry as MultiPolygon).coordinates().map(::rings)
            if (farFrom(polygons, at)) continue
            seenRooms[key] = IndoorFeature(level, "room", name, polygons)
            changed = true
        }
        if (changed || tags != loadedIndoor.tags) {
            loadedIndoor = IndoorTiles(tags, if (changed) seenRooms.values.toList() else loadedIndoor.rooms)
        }
        return loadedIndoor
    }

    /** Zoomed out or the layer off: the rooms gathered go. */
    fun forgetIndoorTiles() {
        seenRooms.clear()
        loadedIndoor = IndoorTiles()
    }

    private fun rings(rings: List<List<Point>>) = rings.map { ring -> ring.map { LngLat(it.longitude(), it.latitude()) } }

    /** A feature's `level` as the tiles have it ("0", "-1;0"; a number written without ".0"). */
    private fun levelText(level: com.google.gson.JsonElement?): String = when {
        level == null || level.isJsonNull -> ""
        level.isJsonPrimitive && level.asJsonPrimitive.isNumber -> level.asNumber.toString().removeSuffix(".0")
        level.isJsonPrimitive -> level.asString
        else -> ""
    }

    /**
     * Shows the rooms of one level (the style shows level 0 until told otherwise); `picking`
     * (several floors in view): off the ground floor the map underneath is dimmed, and the
     * map hides shops on other floors using the place card's directory and named rooms.
     */
    fun setIndoorLevel(level: String?, picking: Boolean, loaded: IndoorTiles, places: List<Place>) {
        val filter = level?.let { onLevel(it, loaded.tags).toString() }.orEmpty()
        val hidden = buildMap {
            if (picking && level != null) {
                val byRoom = otherFloorPois(loaded.rooms, level)
                for (id in POI_LAYERS) {
                    directoryPois(places, level, id == EXTRA_POI_LAYER, byRoom)?.let { put(id, it.toString()) }
                }
            }
        }
        if (filter == indoorFilter && picking == indoorPicking && hidden == indoorHidden) return
        indoorFilter = filter
        indoorLevel = level
        indoorPicking = picking
        indoorHidden = hidden
        style?.let(::syncIndoor)
    }

    private fun syncPois(style: Style) {
        if (cutaway || indoorHidden.isNotEmpty() || poisFiltered) {
            // Ask MapLibre to convert the two large POI filters only when we first change
            // them for a building with several floors, then keep the originals to restore.
            if (poisFilters.isEmpty()) {
                poisFilters = POI_LAYERS.associateWith { (style.getLayer(it) as? SymbolLayer)?.filter }
            }
            for (id in POI_LAYERS) {
                val pois = style.getLayer(id) as? SymbolLayer ?: continue
                val base = poisFilters[id] ?: literal(true)
                // Keep both sources loaded for spoken landmarks while the
                // street ahead is clear of shop names and pins.
                val hidden = indoorHidden[id]
                pois.setFilter(when {
                    cutaway -> literal(false)
                    hidden == null -> base
                    else -> Expression.all(base, Expression.not(Expression.raw(hidden)))
                })
            }
            poisFiltered = cutaway || indoorHidden.isNotEmpty()
        }
    }

    private fun syncIndoor(style: Style) {
        // below or above the street, the street map recedes
        val dimmed = indoorPicking && indoorLevel?.toDoubleOrNull()?.let { it != 0.0 } == true
        style.getLayer(INDOOR_DIM_LAYER)?.setProperties(visibility(if (dimmed) Property.VISIBLE else Property.NONE))
        syncPois(style)
        if (indoorFilter.isEmpty()) return
        for (id in INDOOR_LAYERS) {
            val layer = style.getLayer(id) ?: continue
            val filter = if (id == "owm-indoor-fill") Expression.raw("""["all",$indoorFilter,["==",["geometry-type"],"Polygon"]]""") else Expression.raw(indoorFilter)
            when (layer) {
                is FillLayer -> layer.setFilter(filter)
                is LineLayer -> layer.setFilter(filter)
                is SymbolLayer -> layer.setFilter(filter)
            }
        }
    }

    // ---- 3D (web: MapControls' 3D button) -----------------------------------------------------

    /** Tilted far enough that buildings stand up (and the 3D button shows it). */
    val tilted: Boolean get() = map.cameraPosition.tilt > TILT_3D

    /** Tilts the map for buildings in 3D, or back to looking straight down. */
    fun toggle3d() {
        move(CameraPosition.Builder().tilt(if (tilted) 0.0 else VIEW_3D_TILT), 500)
    }

    private var radar: RadarImage? = null

    /** The rain radar's frame over the map; null: none. */
    fun setRadar(image: RadarImage?) {
        if (image == radar) return
        radar = image
        style?.let(::syncRadar)
    }

    private var airStations: List<AirStation>? = null
    private var airNowMs = 0L

    /**
     * The air quality layer (web: weather/AirQualityLayer.tsx): a dot per station in the index's
     * colour, faded where the reading is old at `nowMs`. Null: off.
     */
    fun setAirStations(stations: List<AirStation>?, nowMs: Long) {
        if (stations == airStations && nowMs == airNowMs) return
        airStations = stations
        airNowMs = nowMs
        style?.let(::syncAir)
    }

    private fun airFeatures(stations: List<AirStation>) = FeatureCollection.fromFeatures(
        mapAirStations(stations).map { s ->
            Feature.fromGeometry(
                Point.fromLngLat(s.lon, s.lat),
                JsonObject().apply {
                    addProperty("id", s.id)
                    addProperty("color", s.index?.let { AIR_COLORS[it] } ?: AIR_SENSOR_COLOR)
                    addProperty("old", isOldReading(s, airNowMs))
                },
            )
        },
    )

    private fun syncAir(style: Style) {
        val stations = airStations
        if (stations == null) {
            style.removeLayer(LAYER_AIR)
            style.removeSource(SRC_AIR)
            return
        }
        val existing = style.getSourceAs<GeoJsonSource>(SRC_AIR)
        if (existing != null) return existing.setGeoJson(airFeatures(stations))
        style.addSource(GeoJsonSource(SRC_AIR, airFeatures(stations)))
        val dark = styleKind == MapStyleKind.DARK || styleKind == MapStyleKind.SATELLITE_DARK
        // an old reading (over two hours) faded: still there, but not as sure as the rest
        val opacity = Expression.switchCase(get("old"), literal(0.4f), literal(1f))
        val layer = CircleLayer(LAYER_AIR, SRC_AIR).withProperties(
            circleColor(get("color")),
            circleRadius(interpolate(linear(), zoom(), stop(5, 3.5f), stop(9, 6f), stop(14, 9f))),
            // the light colours (very good, good) need an edge on a light map, very poor on a dark one
            circleStrokeColor(if (dark) "rgba(255, 255, 255, 0.75)" else "rgba(17, 24, 39, 0.55)"),
            circleStrokeWidth(interpolate(linear(), zoom(), stop(5, 0.75f), stop(12, 1.5f))),
            circleOpacity(opacity),
            circleStrokeOpacity(opacity),
        )
        // over the rain radar (whichever came first), under the labels, as the web app's
        when {
            style.getLayer(LAYER_RADAR) != null -> style.addLayerAbove(layer, LAYER_RADAR)
            style.getLayer(LABELS_START_LAYER) != null -> style.addLayerBelow(layer, LABELS_START_LAYER)
            else -> style.addLayer(layer)
        }
    }

    private var forecast: ForecastPicture? = null

    /** The wind or temperature layer (ForecastOverlay.kt). Null: off. */
    fun setForecast(picture: ForecastPicture?) {
        if (picture === forecast) return
        forecast = picture
        style?.let(::syncForecast)
    }

    private fun syncForecast(style: Style) {
        val picture = forecast ?: return ForecastOverlay.remove(style)
        ForecastOverlay.draw(style, picture, dark = styleKind == MapStyleKind.DARK)
        writeForecast()
    }

    /** The numbers of the view, when the map has come to rest. */
    private fun writeForecast() {
        ForecastOverlay.write(style ?: return, forecast ?: return, visibleBounds, zoom)
    }

    private var warnings: WarningShapes? = null
    private var warningAreas = FeatureCollection.fromFeatures(emptyList<Feature>())

    /** The weather warnings layer (web: weather/WarningsLayer.tsx): areas in their severity's colour. Null: off. */
    fun setWarnings(shapes: WarningShapes?) {
        if (shapes === warnings) return
        warnings = shapes
        style?.let(::syncWarnings)
    }

    /** The tapped warnings' areas as published, as a dashed line. */
    fun setWarningAreas(areas: List<Polygons>) {
        warningAreas = FeatureCollection.fromFeatures(areas.map { Feature.fromGeometry(multiPolygon(it)) })
        style?.getSourceAs<GeoJsonSource>(SRC_WARNINGS_EXACT)?.setGeoJson(warningAreas)
    }

    private fun syncWarnings(style: Style) {
        val shapes = warnings
        if (shapes == null) {
            for (layer in listOf(SRC_WARNINGS_EXACT, LAYER_WARNING_EDGES, SRC_WARNINGS, SRC_WARNING_GAPS)) style.removeLayer(layer)
            for (source in listOf(SRC_WARNINGS_EXACT, SRC_WARNINGS, SRC_WARNING_GAPS)) style.removeSource(source)
            return
        }
        val existing = style.getSourceAs<GeoJsonSource>(SRC_WARNINGS)
        if (existing != null) {
            existing.setGeoJson(shapes.warnings)
            style.getSourceAs<GeoJsonSource>(SRC_WARNING_GAPS)?.setGeoJson(shapes.gaps)
            return
        }
        style.addSource(GeoJsonSource(SRC_WARNING_GAPS, shapes.gaps))
        style.addSource(GeoJsonSource(SRC_WARNINGS, shapes.warnings))
        style.addSource(GeoJsonSource(SRC_WARNINGS_EXACT, warningAreas))
        style.addImage(SRC_WARNING_GAPS, hatchBitmap())
        val color = match(get("level"), literal(WARNING_COLORS[0]), *WARNING_COLORS.mapIndexed { i, c -> stop(i, c) }.toTypedArray())
        val outline = if (styleKind == MapStyleKind.LIGHT) "#1f2937" else "#f9fafb"
        val layers = listOf(
            FillLayer(SRC_WARNING_GAPS, SRC_WARNING_GAPS).withProperties(PropertyFactory.fillPattern(SRC_WARNING_GAPS)),
            FillLayer(SRC_WARNINGS, SRC_WARNINGS).withProperties(PropertyFactory.fillColor(color), PropertyFactory.fillOpacity(0.35f)),
            // (the more severe, the wider: not by colour alone)
            LineLayer(LAYER_WARNING_EDGES, SRC_WARNINGS)
                .withProperties(lineColor(color), lineWidth(interpolate(linear(), get("level"), stop(0, 1f), stop(2, 3f)))),
            LineLayer(SRC_WARNINGS_EXACT, SRC_WARNINGS_EXACT).withProperties(lineColor(outline), lineWidth(2f), lineDasharray(arrayOf(2f, 1f))),
        )
        // under the rain radar, the air quality dots and the labels, whichever came first
        val below = listOf(LAYER_RADAR_AROUND, LAYER_RADAR, LAYER_AIR, LABELS_START_LAYER).firstOrNull { style.getLayer(it) != null }
        for (layer in layers) if (below != null) style.addLayerBelow(layer, below) else style.addLayer(layer)
    }

    private var styleKind = MapStyleKind.LIGHT
    private var contourTiles: String? = null

    /** Contour lines (web: the layers panel's "Contour lines") from this tile URL; null: none. */
    fun setContours(tilesUrl: String?) {
        if (tilesUrl == contourTiles) return
        contourTiles = tilesUrl
        style?.let {
            syncContours(it)
            syncLayerStates()
        }
    }

    private fun syncContours(style: Style) {
        style.removeLayer(LAYER_CONTOUR_LABELS)
        style.removeLayer(LAYER_CONTOUR_LINES)
        style.removeSource(SRC_CONTOURS)
        val tiles = contourTiles ?: return
        val satellite = styleKind == MapStyleKind.SATELLITE || styleKind == MapStyleKind.SATELLITE_DARK
        val dark = styleKind == MapStyleKind.DARK
        val color = if (satellite) "rgba(255,255,255,0.55)" else if (dark) "#8a7a62" else "#a0835a"
        val set = TileSet("2.2.0", tiles + again).apply {
            minZoom = CONTOUR_MIN_ZOOM.toFloat()
            maxZoom = CONTOUR_MAX_ZOOM.toFloat()
        }
        // (computed here: not for MapLibre's cache, which would keep them after a terrain update)
        style.addSource(VectorSource(SRC_CONTOURS, set).apply { setVolatile(true) })
        // with the ground, over the hillshade or the aerial photos, under the roads (web: `ground`)
        val lines = LineLayer(LAYER_CONTOUR_LINES, SRC_CONTOURS).withSourceLayer(CONTOUR_LAYER).withProperties(
            lineColor(color),
            lineOpacity(interpolate(linear(), zoom(), stop(11, 0.25f), stop(14, 0.55f))),
            // level 1 = every 5th line (index contour)
            lineWidth(match(get("level"), literal(0.5f), stop(1, 1.1f))),
        ).apply { minZoom = CONTOUR_MIN_ZOOM.toFloat() }
        val anchor = listOf("owm-hillshade", "owm-imagery", "landuse_pier").firstOrNull { style.getLayer(it) != null }
        if (anchor != null) style.addLayerAbove(lines, anchor) else if (style.getLayer(LABELS_START_LAYER) != null) style.addLayerBelow(lines, LABELS_START_LAYER) else style.addLayer(lines)
        style.addLayerAbove(
            SymbolLayer(LAYER_CONTOUR_LABELS, SRC_CONTOURS).withSourceLayer(CONTOUR_LAYER).withProperties(
                PropertyFactory.symbolPlacement(Property.SYMBOL_PLACEMENT_LINE),
                PropertyFactory.textField(Expression.concat(Expression.numberFormat(get("ele")), literal(" m"))),
                PropertyFactory.textFont(arrayOf("Noto Sans Regular")),
                PropertyFactory.textSize(10f),
                PropertyFactory.textMaxAngle(25f),
                PropertyFactory.symbolSpacing(400f),
                PropertyFactory.textColor(if (satellite) "#ffffff" else color),
                PropertyFactory.textHaloColor(if (satellite) "rgba(0,0,0,0.6)" else if (dark) "#111418" else "#ffffff"),
                PropertyFactory.textHaloWidth(1.2f),
            ).apply {
                minZoom = 13f
                setFilter(Expression.gt(get("level"), literal(0)))
            },
            LAYER_CONTOUR_LINES,
        )
    }

    private var streetServer: String? = null
    private var viewpoints = emptyMap<String, StreetPicture>()

    fun setStreetPhotos(server: String?) {
        if (server == streetServer) return
        streetServer = server
        viewpoints = emptyMap()
        style?.let {
            syncStreetPhotos(it)
            syncLayerStates()
        }
    }

    fun setViewpoints(pictures: List<StreetPicture>) {
        viewpoints = pictures.associateBy { it.id }
        style?.getSourceAs<GeoJsonSource>(SRC_VIEWPOINTS)?.setGeoJson(viewpointFeatures())
    }

    private fun viewpointFeatures() = FeatureCollection.fromFeatures(viewpoints.values.map { p ->
        Feature.fromGeometry(
            Point.fromLngLat(p.lngLat[0], p.lngLat[1]),
            JsonObject().apply {
                addProperty("id", p.id)
                addProperty("panorama", p.panorama)
            },
        )
    })

    private fun syncStreetPhotos(style: Style) {
        for (id in STREET_LAYERS) style.removeLayer(id)
        style.removeSource(SRC_VIEWPOINTS)
        style.removeSource(SRC_STREET)
        val server = streetServer ?: return
        val set = TileSet("2.2.0", "$server/api/places/v1/street/tiles/{z}/{x}/{y}${if (again.isEmpty()) "" else "?$again"}").apply {
            minZoom = STREET_TILES_MIN_ZOOM.toFloat()
            maxZoom = 15f
        }
        style.addSource(VectorSource(SRC_STREET, set))
        fun below(layer: Layer) {
            if (style.getLayer(LABELS_START_LAYER) != null) style.addLayerBelow(layer, LABELS_START_LAYER) else style.addLayer(layer)
        }
        below(
            LineLayer(LAYER_STREET_SEQUENCES, SRC_STREET).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineColor(STREET_COLOR),
                lineOpacity(0.7f),
                lineWidth(interpolate(linear(), zoom(), stop(10, 1f), stop(14, 3f), stop(18, 5f))),
            ).apply { sourceLayer = "sequences" },
        )
        // lines 1–3 px wide are hard to hit: an invisible wide copy takes the taps. Not fully
        // transparent: MapLibre Native doesn't render a line with alpha 0, and what it doesn't
        // render queryRenderedFeatures doesn't find.
        below(
            LineLayer(LAYER_STREET_HIT, SRC_STREET).withProperties(
                lineColor("rgba(0, 0, 0, 0.004)"),
                lineWidth(16f),
            ).apply { sourceLayer = "sequences" },
        )
        // Above the labels: landmarks often sit right on top of isolated panoramas.
        style.addSource(GeoJsonSource(SRC_VIEWPOINTS, viewpointFeatures()))
        style.addLayerBelow(
            CircleLayer(LAYER_STREET_PICTURES, SRC_VIEWPOINTS).withProperties(
                circleColor(Expression.switchCase(get("panorama"), literal("#ffffff"), literal(STREET_COLOR))),
                circleRadius(Expression.switchCase(get("panorama"), literal(5f), literal(4f))),
                circleStrokeColor(Expression.switchCase(get("panorama"), literal(STREET_COLOR), literal("#ffffff"))),
                circleStrokeWidth(2f),
            ).apply { minZoom = STREET_DOTS_MIN_ZOOM.toFloat() },
            LAYER_EVENT_POINTS,
        )
    }

    private fun syncRadar(style: Style) {
        syncRadarImage(style, SRC_RADAR_AROUND, LAYER_RADAR_AROUND, radar?.around)
        syncRadarImage(style, SRC_RADAR, LAYER_RADAR, radar)
    }

    private fun syncRadarImage(style: Style, sourceId: String, layerId: String, image: RadarImage?) {
        if (image == null) {
            style.removeLayer(layerId)
            style.removeSource(sourceId)
            return
        }
        val b = image.bounds
        // corners: top left, top right, bottom right, bottom left
        val quad = LatLngQuad(LatLng(b.north, b.west), LatLng(b.north, b.east), LatLng(b.south, b.east), LatLng(b.south, b.west))
        val source = style.getSourceAs<ImageSource>(sourceId)
        if (source != null) {
            source.setCoordinates(quad)
            // (the one around every forecast frame is the same: not loaded again at each step)
            if (source.uri != image.url) source.setUri(java.net.URI(image.url))
            style.getLayer(layerId)?.let { (it as RasterLayer).minZoom = image.minZoom }
            return
        }
        style.addSource(ImageSource(sourceId, quad, java.net.URI(image.url)))
        // under the labels and the air quality dots, as the web app's
        val layer = RasterLayer(layerId, sourceId).withProperties(rasterOpacity(0.75f), rasterFadeDuration(0f)).apply { minZoom = image.minZoom }
        // (its pixels end exactly at DWD's image: blended, a pale line would show there)
        if (layerId == LAYER_RADAR_AROUND) layer.setProperties(rasterResampling(Property.RASTER_RESAMPLING_NEAREST))
        // (DWD's image first when a refreshed list brings the one around it)
        val below = listOf(LAYER_RADAR, LAYER_AIR, LABELS_START_LAYER).firstOrNull { style.getLayer(it) != null }
        if (below != null) style.addLayerBelow(layer, below) else style.addLayer(layer)
    }

    private fun addOverlays(style: Style) {
        fun overlay(id: String, data: FeatureCollection, enabled: Boolean = true, synchronous: Boolean = false,
            options: GeoJsonOptions = GeoJsonOptions()): MapOverlay =
            MapOverlay(id, data, enabled, synchronous, options).also {
                overlays[id] = it
                style.addSource(it.source)
            }
        val hasLabels = style.getLayer(LABELS_START_LAYER) != null
        fun MapOverlay.below(layer: Layer) {
            attach(layer)
            if (hasLabels) style.addLayerBelow(layer, LABELS_START_LAYER) else style.addLayer(layer)
        }
        fun MapOverlay.above(layer: Layer) {
            attach(layer)
            style.addLayer(layer)
        }
        val width = { scale: Float ->
            interpolate(linear(), zoom(), stop(6, 4f * scale), stop(14, 8f * scale), stop(18, 14f * scale))
        }

        // tolerance 0: as the web app's, or short stretches vanish zoomed out
        val speed = overlay(SRC_FLOW, flowFeatures(), trafficVisible, options = GeoJsonOptions().withTolerance(0f))
        // a dark outline keeps the colours apart from the road tints below (ADR 0015)
        speed.below(
            LineLayer(LAYER_FLOW_CASING, SRC_FLOW).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineColor("#2b1d14"),
                lineWidth(interpolate(linear(), zoom(), stop(6, 2.2f), stop(12, 4.5f), stop(16, 7f))),
                lineOpacity(0.5f),
            ),
        )
        speed.below(
            LineLayer("owm-flow", SRC_FLOW).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineColor(
                    match(
                        get("level"), literal("#16a34a"),
                        stop("moderate", "#eab308"), stop("slow", "#f97316"),
                        stop("jam", "#dc2626"), stop("closed", "#7f1d1d"),
                    ),
                ),
                lineWidth(interpolate(linear(), zoom(), stop(6, 1.2f), stop(12, 2.5f), stop(16, 5f))),
                lineOpacity(0.85f),
            ),
        )

        val reports = overlay(SRC_EVENTS, eventFeatures(), trafficVisible)
        // only what is in force now: a closure that starts tomorrow doesn't close the road
        // today (as the web app; its dot stays, dimmed)
        reports.below(
            LineLayer(LAYER_EVENT_LINES, SRC_EVENTS).withProperties(
                lineColor(match(get("kind"), literal("#f97316"), stop("closure", "#b91c1c"))),
                lineWidth(interpolate(linear(), zoom(), stop(6, 2f), stop(12, 4f), stop(16, 7f))),
                lineDasharray(arrayOf(1.5f, 1f)),
            ).withFilter(
                Expression.all(eq(Expression.geometryType(), literal("LineString")), eq(get("active"), literal(true))),
            ).apply { minZoom = 9f },
        )

        // Round, zero-length dashes make dots, the same distance apart in widths of each line.
        // Below the routes, so they seem to go on from where a route ends.
        val gap = overlay(SRC_ROUTE_GAP, gapFeatures())
        for (casing in listOf(true, false)) {
            gap.below(
                LineLayer(if (casing) "$SRC_ROUTE_GAP-casing" else SRC_ROUTE_GAP, SRC_ROUTE_GAP).withProperties(
                    lineCap(Property.LINE_CAP_ROUND),
                    lineColor(if (casing) "#ffffff" else "#475569"),
                    lineWidth(if (casing) 7f else 4f),
                    lineDasharray(arrayOf(0f, if (casing) 12 / 7f else 3f)),
                ),
            )
        }
        val route = overlay(SRC_ROUTES, routeFeatures())
        route.below(
            LineLayer(LAYER_ROUTE_ALT, SRC_ROUTES).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineColor("#94a3b8"),
                lineWidth(width(1f)),
                lineOpacity(0.9f),
            ).withFilter(eq(get("selected"), literal(false))),
        )
        route.below(
            LineLayer("owm-route-casing", SRC_ROUTES).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineColor("#1e40af"),
                lineWidth(width(1.4f)),
            ).withFilter(eq(get("selected"), literal(true))),
        )
        route.below(
            LineLayer("owm-route", SRC_ROUTES).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineColor("#3b82f6"),
                lineWidth(width(1f)),
            ).withFilter(eq(get("selected"), literal(true))),
        )
        // a public transport connection: each leg in the colour of its line, walks dashed
        val transit = overlay(SRC_TRANSIT, transitFeatures())
        transit.below(
            LineLayer("owm-transit-casing", SRC_TRANSIT).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineColor("#ffffff"),
                lineWidth(width(1.3f)),
            ).withFilter(eq(get("kind"), literal("ride"))),
        )
        transit.below(
            LineLayer("owm-transit", SRC_TRANSIT).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineColor(Expression.toColor(get("color"))),
                lineWidth(width(0.9f)),
            ).withFilter(eq(get("kind"), literal("ride"))),
        )
        transit.below(
            LineLayer("owm-transit-walk", SRC_TRANSIT).withProperties(
                lineColor("#3b82f6"),
                lineWidth(width(0.6f)),
                lineDasharray(arrayOf(0.2f, 1.6f)),
                lineCap(Property.LINE_CAP_ROUND),
            ).withFilter(eq(get("kind"), literal("walk"))),
        )
        transit.below(
            CircleLayer("owm-transit-stops", SRC_TRANSIT).withProperties(
                circleRadius(interpolate(linear(), zoom(), stop(8, 3f), stop(14, 5.5f))),
                circleColor("#ffffff"),
                circleStrokeColor("#0f172a"),
                circleStrokeWidth(2f),
            ).withFilter(eq(get("kind"), literal("stop"))),
        )
        val delays = overlay(SRC_ROUTE_TRAFFIC, congestionFeatures())
        delays.below(
            LineLayer("owm-route-traffic", SRC_ROUTE_TRAFFIC).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                // the colours of the live traffic layer
                lineColor(match(get("level"), literal("#dc2626"), stop("moderate", "#eab308"), stop("slow", "#f97316"))),
                lineWidth(width(1f)),
            ),
        )
        // the way driven in grey, as wide as the route with its casing: the way ahead stands out
        val prefix = overlay(SRC_ROUTE_PREFIX, traveledFeatures(traveled.prefix))
        val end = overlay(SRC_ROUTE_TRAVELED, traveledFeatures(traveled.end))
        // Both casings under both lines, so there is no seam where the two parts meet.
        for (casing in listOf(true, false)) {
            for (part in listOf(prefix, end)) {
                val id = part.id
                part.below(
                    LineLayer(if (casing) "$id-casing" else id, id).withProperties(
                        lineCap(Property.LINE_CAP_ROUND),
                        lineJoin(Property.LINE_JOIN_ROUND),
                        lineColor(if (casing) "#6b7280" else "#9ca3af"),
                        lineWidth(width(if (casing) 1.4f else 1f)),
                    ),
                )
            }
        }

        // above the labels: what the user is looking for must not hide under a street name
        // closures from zoom 9 (as the web app); the many roadworks and warnings only closer
        // in, where their dots don't bury the roads; the dot of one not in force yet dimmed. Dots
        // only for points: a circle layer draws one at every vertex of a line, and a line has its
        // own dot where it starts (eventFeatures)
        val isPoint = eq(Expression.geometryType(), literal("Point"))
        savedIcons.clear()
        addSaved(style, overlay(SRC_SAVED, savedFeatures(style)))
        val eventDotOpacity = Expression.switchCase(eq(get("active"), literal(true)), literal(1f), literal(0.55f))
        reports.above(
            CircleLayer(LAYER_EVENT_POINTS, SRC_EVENTS).withProperties(
                circleColor("#b91c1c"),
                circleRadius(interpolate(linear(), zoom(), stop(9, 5f), stop(14, 8f))),
                circleStrokeColor("#ffffff"),
                circleStrokeWidth(2f),
                circleOpacity(eventDotOpacity),
                circleStrokeOpacity(eventDotOpacity),
            ).withFilter(Expression.all(isPoint, eq(get("kind"), literal("closure")))).apply { minZoom = 9f },
        )
        reports.above(
            CircleLayer(LAYER_EVENT_POINTS_MINOR, SRC_EVENTS).withProperties(
                circleColor("#f97316"),
                circleRadius(interpolate(linear(), zoom(), stop(12, 5f), stop(15, 8f))),
                circleStrokeColor("#ffffff"),
                circleStrokeWidth(2f),
                circleOpacity(eventDotOpacity),
                circleStrokeOpacity(eventDotOpacity),
            ).withFilter(Expression.all(isPoint, Expression.neq(get("kind"), literal("closure")))).apply { minZoom = 12f },
        )
        // what a tool draws: a route's traffic lights, a measured line, the reachable area
        val drawing = overlay(SRC_SKETCH, sketchFeatures())
        val dark = styleKind == MapStyleKind.DARK || styleKind == MapStyleKind.SATELLITE_DARK
        val isReach = eq(get("kind"), literal("reach"))
        drawing.below(
            FillLayer("owm-sketch-fill", SRC_SKETCH).withProperties(
                PropertyFactory.fillColor(get("color")),
                PropertyFactory.fillOpacity(if (dark) Expression.switchCase(isReach, Expression.product(get("opacity"), literal(1.4f)), get("opacity")) else get("opacity")),
            ).withFilter(eq(Expression.geometryType(), literal("Polygon"))),
        )
        drawing.above(
            LineLayer("owm-sketch-line", SRC_SKETCH).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineColor(
                    Expression.coalesce(get("outline"), get("color")).let { if (dark) Expression.switchCase(isReach, literal("#4ade80"), it) else it },
                ),
                // (many small areas far away: their edges would hide them)
                lineWidth(interpolate(linear(), zoom(), stop(7, Expression.switchCase(isReach, Expression.product(get("width"), literal(0.35f)), get("width"))), stop(11, get("width")))),
            ).withFilter(Expression.neq(get("kind"), literal("measure"))),
        )
        // the measured line: dashed and dark, in a white casing that keeps it seen on the dark map and on imagery
        drawing.above(
            LineLayer("owm-sketch-measure-casing", SRC_SKETCH).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineColor("#ffffff"),
                lineWidth(5.5f),
                lineOpacity(0.9f),
            ).withFilter(Expression.all(eq(get("kind"), literal("measure")), eq(Expression.geometryType(), literal("LineString")))),
        )
        drawing.above(
            LineLayer("owm-sketch-measure", SRC_SKETCH).withProperties(
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineColor(get("color")),
                lineWidth(get("width")),
                lineDasharray(arrayOf(2f, 1.5f)),
            ).withFilter(Expression.all(eq(get("kind"), literal("measure")), eq(Expression.geometryType(), literal("LineString")))),
        )
        drawing.above(
            CircleLayer("owm-sketch-dots", SRC_SKETCH).withProperties(
                circleColor("#ffffff"),
                circleRadius(6f),
                circleStrokeColor(get("color")),
                circleStrokeWidth(3f),
            ).withFilter(Expression.all(eq(Expression.geometryType(), literal("Point")), Expression.neq(get("kind"), literal("signal")), Expression.not(Expression.has("label")))),
        )
        drawing.above(
            SymbolLayer("owm-sketch-labels", SRC_SKETCH).withProperties(
                PropertyFactory.textField(get("label")),
                PropertyFactory.textFont(arrayOf("Noto Sans Medium")),
                PropertyFactory.textSize(14f),
                // (beside its point where another label is above it)
                PropertyFactory.textVariableAnchor(arrayOf(Property.TEXT_ANCHOR_BOTTOM, Property.TEXT_ANCHOR_RIGHT, Property.TEXT_ANCHOR_LEFT, Property.TEXT_ANCHOR_TOP)),
                PropertyFactory.textRadialOffset(0.3f),
                PropertyFactory.textPadding(4f),
                PropertyFactory.textColor(if (dark) "#bbf7d0" else "#14532d"),
                PropertyFactory.textHaloColor(if (dark) "#111418" else "#ffffff"),
                PropertyFactory.textHaloWidth(2f),
            ).withFilter(Expression.has("label")),
        )
        // traffic lights as the web app's: small traffic-light icons, from zoom 13
        style.addImage(IMG_SIGNAL, signalBitmap())
        drawing.above(
            SymbolLayer("owm-sketch-signals", SRC_SKETCH).withProperties(
                iconImage(IMG_SIGNAL),
                PropertyFactory.iconSize(interpolate(linear(), zoom(), stop(13, 0.5f), stop(17, 0.9f))),
                iconAllowOverlap(true),
                iconIgnorePlacement(true),
            ).withFilter(eq(get("kind"), literal("signal"))).apply { minZoom = 13f },
        )
        val pins = overlay(SRC_MARKERS, markerFeatures())
        pins.above(
            CircleLayer(LAYER_MARKERS, SRC_MARKERS).withProperties(
                circleColor(
                    match(
                        get("role"), literal("#dc2626"),
                        stop("start", "#ffffff"), stop("stop", "#1e40af"), stop("result", "#15803d"), stop("along", "#7c3aed"),
                        stop("charge", "#15803d"), stop("live", "#2563eb"), stop("meet", "#7c3aed"), stop("shared", "#7c3aed"),
                        // not the destination's red beside it (web: .marker.pin.over-trip)
                        stop("overTrip", "#2563eb"),
                        stop("parked", "#1d4ed8"),
                    ),
                ),
                circleRadius(match(get("role"), literal(9f), stop("result", 7f), stop("start", 7f), stop("along", 7f), stop("charge", 10f), stop("live", 10f), stop("meet", 10f), stop("shared", 8f), stop("parked", 11f))),
                circleStrokeColor(match(get("role"), literal("#ffffff"), stop("start", "#1e40af"))),
                circleStrokeWidth(3f),
            ),
        )

        pins.above(
            SymbolLayer("owm-markers-n", SRC_MARKERS).withProperties(
                PropertyFactory.textField(get("n")),
                PropertyFactory.textFont(arrayOf("Noto Sans Medium")),
                PropertyFactory.textSize(12f),
                PropertyFactory.textAllowOverlap(true),
                PropertyFactory.textIgnorePlacement(true),
                PropertyFactory.textColor("#ffffff"),
            ).withFilter(Expression.has("n")),
        )

        // without the web's stretch zones and content box: MapLibre Native drew the badges
        // hundreds of pixels wide with them; scaled as a whole, the corners of a long ref get a
        // little wider
        style.addImage(IMG_TRANSIT_BADGE, transitBadge(), true)
        navigationIcons.clear()
        style.addImage(IMG_CONE, coneBitmap())
        // at once, so that the dot moves together with the beam, which is no feature
        val puck = overlay(SRC_ME, meFeatures(style), synchronous = true)
        puck.above(
            CircleLayer("owm-me-accuracy", SRC_ME).withProperties(
                circleColor("#3b82f6"),
                circleOpacity(0.15f),
                circlePitchAlignment(Property.CIRCLE_PITCH_ALIGNMENT_MAP),
                // metres as pixels: doubles with every zoom level
                circleRadius(interpolate(exponential(2f), zoom(), stop(0, get("r0")), stop(22, get("r22")))),
            ).withFilter(Expression.has("r0")),
        )
        // the way the phone points: under the dot, flat on the map
        // The compass turns it many times a second. As a symbol, each turn made MapLibre place
        // every label of the map again, and draw it at full speed until that was done.
        beam = LocationIndicatorLayer(LAYER_ME_CONE).also {
            val atOnce = TransitionOptions(0, 0)
            it.setBearingTransition(atOnce)
            it.setLocationTransition(atOnce)
            // half of the perspective, as for symbols that lie on the map
            it.setProperties(bearingImage(IMG_CONE), perspectiveCompensation(0.5f))
            style.addLayer(it)
        }
        syncBeam()
        puck.above(
            CircleLayer(LAYER_ME_DOT, SRC_ME).withProperties(
                circleColor("#2563eb"),
                circleRadius(7f),
                circleStrokeColor("#ffffff"),
                circleStrokeWidth(3f),
            ).withFilter(Expression.not(Expression.has("bearing"))),
        )
        puck.above(
            SymbolLayer("owm-me-position", SRC_ME).withProperties(
                iconImage(get("vehicle")),
                iconRotate(get("bearing")),
                iconPitchAlignment(Property.ICON_PITCH_ALIGNMENT_VIEWPORT),
                iconRotationAlignment(Property.ICON_ROTATION_ALIGNMENT_MAP),
                iconAllowOverlap(true),
                iconIgnorePlacement(true),
            ).withFilter(Expression.has("vehicle")),
        )
    }

    /**
     * The badge behind a transit line's ref, tinted per line by the style: a rounded box as an
     * SDF (web: transitLayer.ts `transitBadge`, with a narrower margin).
     */
    private fun transitBadge(): Bitmap {
        val w = TB_W.toInt()
        val h = TB_H.toInt()
        val r = 5f * TB_RATIO
        val pixels = IntArray(w * h)
        for (y in 0 until h) for (x in 0 until w) {
            // signed distance to the rounded box (negative inside)
            val qx = abs(x + 0.5f - w / 2f) - (w / 2f - TB_MARGIN - r)
            val qy = abs(y + 0.5f - h / 2f) - (h / 2f - TB_MARGIN - r)
            val d = hypot(max(qx, 0f), max(qy, 0f)) + min(max(qx, qy), 0f) - r
            // MapLibre's SDF icons: 191 (0.75) is the edge, falling by 255 over 8 px per pixel ratio
            val a = (191 - d / TB_SDF * 191).roundToInt().coerceIn(0, 255)
            pixels[y * w + x] = a shl 24
        }
        val bitmap = Bitmap.createBitmap(pixels, w, h, Bitmap.Config.ARGB_8888)
        // MapLibre takes the image's pixel ratio from its density
        bitmap.density = (TB_RATIO * android.util.DisplayMetrics.DENSITY_DEFAULT).toInt()
        return bitmap
    }

    private fun navigationBitmap(@DrawableRes id: Int): Bitmap {
        val drawable = requireNotNull(ContextCompat.getDrawable(context, id))
        // MapLibre reads the pixel ratio from the bitmap. On Android Auto the drawable is
        // sized for the car display, but toBitmap() gives it the phone's density by default.
        return drawable.toBitmap().apply { density = context.resources.displayMetrics.densityDpi }
    }

    /**
     * A traffic light, 12 × 24 dp: dark housing in a white rim (seen on light and dark maps) with
     * red, amber and green lamps. A dot looked like the route's destination pin
     * (web: RoadBreakdown.tsx `addSignalImage`).
     */
    private fun signalBitmap(): Bitmap {
        val metrics = context.resources.displayMetrics
        val d = metrics.density
        val bitmap = createBitmap((12 * d).roundToInt(), (24 * d).roundToInt())
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        paint.color = "#ffffff".toColorInt()
        canvas.drawRoundRect(RectF(0f, 0f, 12 * d, 24 * d), 4 * d, 4 * d, paint)
        paint.color = "#1f2937".toColorInt()
        canvas.drawRoundRect(RectF(1.5f * d, 1.5f * d, 10.5f * d, 22.5f * d), 3 * d, 3 * d, paint)
        for ((color, y) in listOf("#ef4444" to 6f, "#facc15" to 12f, "#22c55e" to 18f)) {
            paint.color = color.toColorInt()
            canvas.drawCircle(6 * d, y * d, 2.6f * d, paint)
        }
        // MapLibre takes the image's pixel ratio from its density
        bitmap.density = metrics.densityDpi
        return bitmap
    }

    /**
     * An emoji on a disc, 28 dp with its shadow (web: SavedLayer.tsx `addIcon`): a colour inside a
     * white edge, as plates, cups and beds are white themselves.
     */
    private fun emojiBitmap(emoji: String): Bitmap {
        val metrics = context.resources.displayMetrics
        val d = metrics.density
        val bitmap = createBitmap((28 * d).roundToInt(), (28 * d).roundToInt())
        val canvas = Canvas(bitmap)
        val c = bitmap.width / 2f
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        paint.color = "#ffffff".toColorInt()
        paint.setShadowLayer(2 * d, 0f, 0.5f * d, "#73000000".toColorInt())
        canvas.drawCircle(c, c, 11 * d, paint)
        paint.clearShadowLayer()
        paint.color = "#bfdbfe".toColorInt()
        canvas.drawCircle(c, c, 9.5f * d, paint)
        paint.color = "#111827".toColorInt()
        paint.textSize = 13 * d
        val box = Rect()
        paint.getTextBounds(emoji, 0, emoji.length, box)
        canvas.drawText(emoji, c - box.exactCenterX(), c - box.exactCenterY(), paint)
        // MapLibre takes the image's pixel ratio from its density
        bitmap.density = metrics.densityDpi
        return bitmap
    }

    /** A beam fading outwards from the middle, pointing up: the middle is the position. */
    private fun coneBitmap(): Bitmap {
        val size = (96 * context.resources.displayMetrics.density).toInt()
        val bitmap = createBitmap(size, size)
        val c = size / 2f
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        paint.shader = RadialGradient(
            c, c, c,
            intArrayOf("#992563eb".toColorInt(), "#002563eb".toColorInt()),
            null,
            Shader.TileMode.CLAMP,
        )
        // 70° wide, centred on "up" (Canvas angles: clockwise from 3 o'clock)
        Canvas(bitmap).drawArc(0f, 0f, size.toFloat(), size.toFloat(), -90f - 35f, 70f, true, paint)
        return bitmap
    }

    private fun line(points: List<LngLat>) = LineString.fromLngLats(points.map { Point.fromLngLat(it.lon, it.lat) })

    private fun flowFeatures() = FeatureCollection.fromFeatures(
        flow.filter { it.coordinates.size >= 2 }.map {
            Feature.fromGeometry(line(it.coordinates), JsonObject().apply { addProperty("level", it.level.wire) })
        },
    )

    private fun eventFeatures() = FeatureCollection.fromFeatures(
        events.mapNotNull { e ->
            val geometry = when (val g = e.geometry) {
                is EventGeometry.Point -> Point.fromLngLat(g.at.lon, g.at.lat)
                is EventGeometry.Line -> if (g.coordinates.size >= 2) line(g.coordinates) else return@mapNotNull null
            }
            val props = JsonObject().apply {
                addProperty("id", e.id)
                addProperty("kind", if (e.kind == TrafficEventKind.CLOSURE || e.blocking) "closure" else "other")
                addProperty("active", e.active)
            }
            // a line also gets a point where it starts, so it can be tapped at any zoom
            val start = (e.geometry as? EventGeometry.Line)?.coordinates?.first()
            listOfNotNull(
                Feature.fromGeometry(geometry, props),
                start?.let { Feature.fromGeometry(Point.fromLngLat(it.lon, it.lat), props) },
            )
        }.flatten(),
    )

    private fun routeFeatures() = FeatureCollection.fromFeatures(
        // the selected route last: drawn on top, and hit first
        routes.withIndex().sortedBy { it.index == selectedRoute }.filter { it.value.shape.size >= 2 }.map { (i, r) ->
            Feature.fromGeometry(
                line(r.shape),
                JsonObject().apply {
                    addProperty("index", i)
                    addProperty("selected", i == selectedRoute)
                },
            )
        },
    )

    /** A white direction on the actual road surface, above roofs and
     * labels, below the vehicle. Allocate its source only at the first
     * junction and reuse it across GPS fixes and subsequent turns. */
    fun setTurn(points: List<LngLat>) {
        if (points === turn) return
        turn = points
        style?.let { syncTurn(it) }
    }

    private fun syncTurn(style: Style) {
        val existing = overlays[SRC_TURN]
        if (existing == null && turn.isEmpty()) return
        val data = FeatureCollection.fromFeatures(if (turn.isEmpty()) emptyList() else listOf(
            Feature.fromGeometry(Polygon.fromLngLats(listOf(turn.map { Point.fromLngLat(it.lon, it.lat) }))),
        ))
        if (existing != null) {
            existing.setGeoJson(data)
            return
        }
        val overlay = MapOverlay(SRC_TURN, data, enabled = cutaway, synchronous = true,
            options = GeoJsonOptions().withMaxZoom(18).withTolerance(0f))
        overlays[SRC_TURN] = overlay
        style.addSource(overlay.source)
        fun add(layer: Layer) {
            layer.minZoom = 16.5f
            overlay.attach(layer)
            style.addLayerBelow(layer, "owm-me-accuracy")
        }
        add(LineLayer("$SRC_TURN-rim", SRC_TURN).withProperties(
            lineColor("#133880"), lineWidth(4f), lineJoin(Property.LINE_JOIN_ROUND),
            PropertyFactory.lineTranslate(arrayOf(0f, 1f)), PropertyFactory.lineTranslateAnchor(Property.LINE_TRANSLATE_ANCHOR_VIEWPORT),
        ))
        add(FillLayer(SRC_TURN, SRC_TURN).withProperties(PropertyFactory.fillColor("#ffffff")))
    }

    private fun gapFeatures() = FeatureCollection.fromFeatures(routeGaps.map { Feature.fromGeometry(line(it)) })

    private fun transitFeatures(): FeatureCollection {
        val features = ArrayList<Feature>()
        for (leg in transitLegs) {
            if (leg.shape.size < 2) continue
            // a drive (P+R, an Outing's) solid grey, a bike or scooter solid teal, walks dashed
            val color = when (leg.kind) {
                LegKind.CAR -> "#475569"
                LegKind.BIKE, LegKind.RENTAL -> "#0d9488"
                else -> leg.color ?: "#475569"
            }
            features += Feature.fromGeometry(
                line(leg.shape),
                JsonObject().apply {
                    addProperty("kind", if (leg.kind == LegKind.WALK) "walk" else "ride")
                    addProperty("color", color)
                },
            )
            // Mark the exact pickup and return points, including rides without station names.
            if (leg.kind == LegKind.TRANSIT || leg.kind == LegKind.RENTAL) {
                for (stop in listOf(leg.from, leg.to)) {
                    features += Feature.fromGeometry(
                        Point.fromLngLat(stop.lngLat.lon, stop.lngLat.lat),
                        JsonObject().apply { addProperty("kind", "stop") },
                    )
                }
            }
        }
        return FeatureCollection.fromFeatures(features)
    }

    private fun traveledFeatures(parts: List<List<LngLat>>) = FeatureCollection.fromFeatures(
        parts.map { Feature.fromGeometry(line(it)) },
    )

    private fun congestionFeatures() = FeatureCollection.fromFeatures(
        congestion.map {
            Feature.fromGeometry(
                line(it.coordinates),
                JsonObject().apply {
                    addProperty(
                        "level",
                        when (it.level) {
                            CongestionLevel.MODERATE -> "moderate"
                            CongestionLevel.SLOW -> "slow"
                            CongestionLevel.JAM -> "jam"
                        },
                    )
                },
            )
        },
    )

    private fun markerFeatures(): FeatureCollection {
        val moving = dragged
        // only the first pin of the dragged one's id and role moves (one place twice as a stop)
        val movingIndex = moving?.let { (hit, _) -> markers.indexOfFirst { (p, r) -> p.id == hit.id && r == hit.role } } ?: -1
        // the suggested charging stops and the places to meet are numbered as in their lists
        // (web: EvStops.tsx, TripTools' meeting markers)
        val counts = HashMap<String, Int>()
        return FeatureCollection.fromFeatures(markers.mapIndexed { i, (place, role) ->
            val at = moving?.takeIf { i == movingIndex }?.second ?: place.lngLat
            Feature.fromGeometry(
                Point.fromLngLat(at.lon, at.lat),
                JsonObject().apply {
                    addProperty("id", place.id)
                    addProperty("role", role)
                    if (role == "charge" || role == "meet") addProperty("n", counts.merge(role, 1, Int::plus).toString())
                    if (role == "parked") addProperty("n", "P")
                },
            )
        })
    }

    private fun sketchFeatures() = FeatureCollection.fromFeatures(
        sketch.map { item ->
            val props = JsonObject().apply {
                addProperty("kind", item.kind)
                addProperty("color", item.color)
            }
            when (item) {
                is Sketch.Dot -> Feature.fromGeometry(Point.fromLngLat(item.at.lon, item.at.lat), props)
                is Sketch.Label -> Feature.fromGeometry(Point.fromLngLat(item.at.lon, item.at.lat), props.apply { addProperty("label", item.text) })
                is Sketch.Path -> Feature.fromGeometry(line(item.points), props.apply { addProperty("width", item.width) })
                is Sketch.Area -> Feature.fromGeometry(
                    Polygon.fromLngLats(item.rings.map { ring -> ring.map { Point.fromLngLat(it.lon, it.lat) } }),
                    props.apply {
                        addProperty("opacity", item.opacity)
                        addProperty("width", item.width)
                        item.outline?.let { addProperty("outline", it) }
                    },
                )
            }
        },
    )

    private fun meFeatures(style: Style): FeatureCollection {
        val puck = me?.takeIf { path == null } ?: return FeatureCollection.fromFeatures(emptyList())
        val props = JsonObject()
        puck.bearing?.let { props.addProperty("bearing", it) }
        puck.icon?.let { icon ->
            // The image must be in this style before the feature references it.
            // Most maps never need a vehicle. A trip usually needs only one.
            if (navigationIcons.add(icon)) style.addImage(icon.image, navigationBitmap(icon.drawable))
            props.addProperty("vehicle", icon.image)
        }
        puck.circleM?.let { accuracy ->
            // pixels per metre at zoom 0 at this latitude (512 px tiles)
            val perMetre = 512 / (2 * PI * 6_378_137 * cos(puck.at.lat * PI / 180))
            props.addProperty("r0", accuracy * perMetre)
            props.addProperty("r22", accuracy * perMetre * 2.0.pow(22))
        }
        return FeatureCollection.fromFeatures(listOf(Feature.fromGeometry(Point.fromLngLat(puck.at.lon, puck.at.lat), props)))
    }

    /** Their names, then the icons over them: no name takes the room of another place's icon. */
    private fun addSaved(style: Style, mine: MapOverlay) {
        val dark = styleKind == MapStyleKind.DARK || styleKind == MapStyleKind.SATELLITE_DARK
        val names = SymbolLayer(LAYER_SAVED_NAMES, SRC_SAVED).withProperties(
            PropertyFactory.symbolSortKey(get("order")),
            PropertyFactory.textField(get("name")),
            PropertyFactory.textFont(arrayOf("Noto Sans Medium")),
            PropertyFactory.textSize(12f),
            // (just below the icon's box: a name that touches it would not be drawn)
            PropertyFactory.textOffset(arrayOf(0f, 1.3f)),
            PropertyFactory.textPadding(1f),
            PropertyFactory.textAnchor(Property.TEXT_ANCHOR_TOP),
            PropertyFactory.textMaxWidth(9f),
            PropertyFactory.textColor(if (dark) "#fde68a" else "#854d0e"),
            PropertyFactory.textHaloColor(if (dark) "#111827" else "#ffffff"),
            PropertyFactory.textHaloWidth(1.5f),
        ).apply { minZoom = 13f }
        val icons = SymbolLayer(LAYER_SAVED, SRC_SAVED).withProperties(
            iconImage(get("icon")),
            // Labels of the map make room for them, and of two on one spot the first is drawn: a
            // place with the user's own label, then the newest
            PropertyFactory.symbolSortKey(get("order")),
            PropertyFactory.iconPadding(0f),
        )
        for (layer in listOf(names, icons)) {
            mine.attach(layer)
            style.addLayer(layer)
        }
        savedZooms(style)
    }

    /** An open list is seen whole: from any zoom, also where its places are close together. */
    private fun savedZooms(style: Style) {
        val icons = style.getLayer(LAYER_SAVED) ?: return
        icons.minZoom = if (savedAnyZoom) 0f else SAVED_MIN_ZOOM
        icons.setProperties(iconAllowOverlap(savedAnyZoom))
    }

    /** The user's saved places (web: place/SavedLayer.tsx), each with its emoji; `anyZoom`: their list is open. */
    fun setSaved(places: List<ShownPlace>, anyZoom: Boolean) {
        if (anyZoom != savedAnyZoom) {
            savedAnyZoom = anyZoom
            style?.let(::savedZooms)
        }
        if (places == saved) return
        saved = places
        style?.let { overlays[SRC_SAVED]?.setGeoJson(savedFeatures(it)) }
    }

    private fun savedFeatures(style: Style) = FeatureCollection.fromFeatures(
        saved.mapIndexed { order, p ->
            val image = "owm-saved-${p.icon}"
            // the image must be in this style before a feature asks for it
            if (savedIcons.add(p.icon)) style.addImage(image, emojiBitmap(p.icon))
            Feature.fromGeometry(
                Point.fromLngLat(p.place.lngLat.lon, p.place.lngLat.lat),
                JsonObject().apply {
                    addProperty("id", p.place.id)
                    addProperty("icon", image)
                    addProperty("name", p.name)
                    addProperty("order", order)
                },
            )
        },
    )

    fun setFlow(segments: List<FlowSegment>) {
        if (segments === flow) return
        flow = segments
        overlays[SRC_FLOW]?.setGeoJson(flowFeatures())
    }

    fun setEvents(list: List<TrafficEvent>) {
        if (list === events) return
        events = list
        overlays[SRC_EVENTS]?.setGeoJson(eventFeatures())
    }

    fun setTrafficVisible(visible: Boolean) {
        if (visible == trafficVisible) return
        trafficVisible = visible
        overlays[SRC_FLOW]?.enable(visible)
        overlays[SRC_EVENTS]?.enable(visible)
    }

    fun setRoutes(list: List<Route>, selected: Int) {
        // A via label or the time without live traffic can arrive after the line. The line
        // and its hit target change only with the geometry, order or selection.
        val same = selected == selectedRoute && sameRouteLines(routes, list)
        routes = list
        selectedRoute = selected
        if (!same) overlays[SRC_ROUTES]?.setGeoJson(routeFeatures())
    }

    /** What is left from where the route ends to its places, in straight lines (`missedStops`). */
    fun setRouteGaps(gaps: List<List<LngLat>>) {
        if (gaps == routeGaps) return
        routeGaps = gaps
        overlays[SRC_ROUTE_GAP]?.setGeoJson(gapFeatures())
    }

    /** The legs of a public transport connection (none: nothing drawn). */
    fun setTransit(legs: List<TransitLeg>) {
        if (legs === transitLegs) return
        transitLegs = legs
        overlays[SRC_TRANSIT]?.setGeoJson(transitFeatures())
    }

    fun setCongestion(spans: List<CongestionSpan>) {
        if (spans === congestion) return
        congestion = spans
        overlays[SRC_ROUTE_TRAFFIC]?.setGeoJson(congestionFeatures())
    }

    /**
     * The part of the route `shape` driven already, up to `snap` on it (web: RouteLayer.tsx
     * `showTraveled`). Without `snap` (off the route) the last part drawn of this route stays;
     * no `shape`: none.
     */
    fun setTraveled(shape: List<LngLat>?, snap: Snap?) {
        val changed = shape !== driven.first
        driven = shape to snap
        // (while riding, the line ends under the vehicle: [lead])
        if (path == null || changed) drawTraveled(snap)
    }

    private fun drawTraveled(snap: Snap?) {
        val prefix = traveled.prefix
        val end = traveled.end
        traveled.update(driven.first, snap)
        if (prefix !== traveled.prefix) overlays[SRC_ROUTE_PREFIX]?.setGeoJson(traveledFeatures(traveled.prefix))
        if (end !== traveled.end) overlays[SRC_ROUTE_TRAVELED]?.setGeoJson(traveledFeatures(traveled.end))
    }

    /** Places to mark, each with its role: "selected" ("overTrip" beside a trip's), "destination", "start", "stop" or "result". */
    fun setMarkers(list: List<Pair<Place, String>>) {
        if (dragged == null && list == markers) return
        markers = list
        dragged = null
        overlays[SRC_MARKERS]?.setGeoJson(markerFeatures())
    }

    /** What a tool draws on the map (none: nothing). */
    fun setSketch(items: List<Sketch>) {
        if (items === sketch) return
        sketch = items
        overlays[SRC_SKETCH]?.setGeoJson(sketchFeatures())
    }

    fun setMe(puck: MePuck?) {
        if (puck == me) return
        val before = me
        me = puck
        if (puck?.icon != before?.icon) syncBuildings()
        if (path != null) {
            if (puck.rides()) {
                puck?.icon?.let { vehicle?.show(it) }
                return
            }
            stopRiding()
        }
        if (puck?.at != before?.at) drawTraveled(driven.second)
        val loaded = style ?: return
        syncBeam()
        // At rest the compass and the accuracy still change: nothing to draw but the beam.
        if (puck?.copy(heading = null, accuracyM = puck.circleM) == before?.copy(heading = null, accuracyM = before.circleM)) return
        overlays[SRC_ME]?.setGeoJson(meFeatures(loaded))
    }

    /** Turns the beam to where the phone points, at the position; hidden while that isn't known. */
    private fun syncBeam() {
        val beam = beam ?: return
        val puck = me
        val heading = puck?.heading
        if (puck == null || heading == null) {
            beam.setProperties(visibility(Property.NONE))
        } else {
            beam.setProperties(visibility(Property.VISIBLE), location(arrayOf(puck.at.lat, puck.at.lon, 0.0)), bearing(heading))
        }
    }

    /** At zoom 3 a 30° trip already spans 341 dp, before the sheet and controls. */
    private fun syncMinZoom() = map.setMinZoomPreference(if (servedRegion.value.wide) 1.0 else 3.0)

    /** With the compass beam under it, it stays on the map. */
    private fun MePuck?.rides() = this?.icon != null && heading == null

    // ---- riding along ------------------------------------------------------------------------

    /** Set once the camera has caught up with the vehicle: that stands still on the screen, the map moves under it. */
    private var path: RidePath? = null
    private var catchUpUntilMs = 0L
    private var restDue = false
    private var driven: Pair<List<LngLat>?, Snap?> = null to null
    private var drivenAtMs = 0.0
    private var paddingBefore = doubleArrayOf(0.0, 0.0, 0.0, 0.0)
    private var paddingAtMs = 0L
    private var shownPadding = paddingBefore
    private val frames = Choreographer.getInstance()
    private val onFrame = Choreographer.FrameCallback { lead(it / 1e6) }
    private val hideVehicle = Runnable { vehicle?.hide() }

    /** Follow a vehicle along the [shape] of its route, to where it is by now ([RidePath]), without a stop at each position. */
    internal fun ride(to: RideView, shape: List<LngLat>, animate: Boolean = true) {
        val bearing = if (to.northUp) 0.0 else to.heading
        if (vehicle == null || !me.rides()) return follow(to.at, bearing, to.zoom, to.tilt)
        val now = SystemClock.uptimeMillis()
        // after a long time without positions the way there is not a drive
        if (path?.let { !it.moving && distanceM(it.at(now.toDouble()).at, to.at) > FAR_M } == true) stopRiding()
        val path = path
        if (path == null && !animate) {
            // A new car display opens on the vehicle without a flight across the map.
            follow(to.at, bearing, to.zoom, to.tilt, durationMs = 0)
            startRiding(to, shape)
        } else if (path == null) {
            // (a position that comes on the way there doesn't start the way anew)
            val left = if (intent != null && intent === followed) catchUpUntilMs - now else null
            if (left == null || left <= -SOON_MS) catchUpUntilMs = now + CATCH_UP_MS
            follow(to.at, bearing, to.zoom, to.tilt, (catchUpUntilMs - now).toInt().coerceAtLeast(SOON_MS)) { startRiding(to, shape) }
        } else {
            path.fix(to, shape, now.toDouble())
            restDue = true
            leadOn()
        }
        intent = { if (this.path == null) ride(to, shape) else leadOn() }
        followed = intent
    }

    private fun startRiding(at: RideView, shape: List<LngLat>) {
        val icon = me?.icon
        if (path != null || icon == null || !me.rides()) return
        path = RidePath(at, shape, SystemClock.uptimeMillis().toDouble())
        paddingBefore = padding
        shownPadding = padding
        mainHandler.removeCallbacks(hideVehicle)
        vehicle?.show(icon)
        leadOn()
        style?.let { overlays[SRC_ME]?.setGeoJson(meFeatures(it)) }
    }

    /**
     * Puts the camera where the vehicle is at this refresh of the screen, and so on until it
     * stands. MapLibre's own moves can't be joined without a jerk: the next one starts a frame late.
     */
    private fun lead(ms: Double) {
        val path = path ?: return
        // A finger that moves the map gets it: setting the camera now would hide that from MapLibre's listeners.
        if (map.gesturesManager.run {
                moveGestureDetector.isInProgress || standardScaleGestureDetector.isInProgress ||
                    rotateGestureDetector.isInProgress || shoveGestureDetector.isInProgress
            }
        ) return leadOn()
        val view = path.at(ms)
        val share = ((ms - paddingAtMs) / PADDING_MS).coerceIn(0.0, 1.0)
        val room = DoubleArray(4) { paddingBefore[it] + (padding[it] - paddingBefore[it]) * share }
        shownPadding = room
        val position = CameraPosition.Builder().target(LatLng(view.at.lat, view.at.lon)).zoom(view.zoom).tilt(view.tilt).padding(room)
        view.bearing?.let { position.bearing(it) }
        map.moveCamera(CameraUpdateFactory.newCameraPosition(position.build()))
        vehicle?.place(((room[0] - room[2]) / 2).toFloat(), ((room[1] - room[3]) / 2).toFloat(), ((view.heading ?: 0.0) - (view.bearing ?: 0.0)).toFloat())
        val on = path.moving || share < 1
        if (!on || ms - drivenAtMs >= DRIVEN_EVERY_MS) {
            drivenAtMs = ms
            // (a new route is here before the first position on it)
            drawTraveled(view.snap?.takeIf { path.line === driven.first } ?: driven.second)
        }
        if (on) leadOn()
    }

    private fun leadOn() {
        frames.removeFrameCallback(onFrame)
        frames.postFrameCallback(onFrame)
    }

    /** Whether the camera's last rest is news: while riding it rests in every frame, so once per position. */
    var rested = true
        private set

    private fun restCounts(): Boolean {
        val path = path ?: return true
        return (restDue || !path.moving).also { restDue = false }
    }

    /** The camera stays where it is, also when the panels change their size: arrived, or no trip any more. */
    fun stopFollowing() {
        if (intent === followed) intent = null
        followed = null
        if (cutaway) syncBuildings()
        stopRiding()
    }

    /** Back to the symbol on the map, where the vehicle is seen now. */
    fun stopRiding() {
        val at = path?.at(SystemClock.uptimeMillis().toDouble())?.at ?: return
        path = null
        frames.removeFrameCallback(onFrame)
        val puck = me
        if (puck?.icon != null) me = puck.copy(at = at)
        style?.let { overlays[SRC_ME]?.setGeoJson(meFeatures(it)) }
        // (the symbol is on the map a few frames later)
        mainHandler.postDelayed(hideVehicle, 80)
    }

    /**
     * The world overview under the regional map is only drawn while the view reaches beyond the
     * region: hidden layers make MapLibre skip its tiles (the web app's `syncBackdrop`).
     */
    private fun syncBackdrop() {
        val style = style ?: return
        val show = !servedRegion.value.contains(visibleBounds)
        if (show == backdropShown) return
        backdropShown = show
        val value = if (show) Property.VISIBLE else Property.NONE
        for (layer in style.layers) if (layer.id.startsWith("backdrop-")) layer.setProperties(visibility(value))
    }

    /**
     * Shields worked out by the style are only right in the few countries it was made for: in
     * another one, the style again for there.
     */
    private fun syncShields() {
        val countries = shieldsFor ?: return
        val here = countryAt(center) ?: return
        if (styleLoading || here in countries) return
        styleKey = null
        restyle?.invoke()
    }

    /** Only the browsing phone map opts in. Navigation, Auto and offline maps
     * need no raster tiles, and every new style starts with this layer hidden. */
    fun setGroundColours(allowed: Boolean) {
        if (groundAllowed == allowed) return
        groundAllowed = allowed
        syncBuildings()
    }

    /** Both the phone and Android Auto use this camera. Change the layer
     * properties only at the crossings, never on every location fix.
     * A false vertical gradient on our opaque walls selects the junction
     * cutaway in MapLibre, without rebuilding a tile or a second style. */
    private fun syncBuildings(entering: Boolean = false) {
        if (styleLoading) return
        val style = style ?: return
        val tilted = map.cameraPosition.tilt > TILT_3D
        val driving = (tilted || entering) && followed != null && intent === followed && me?.icon != null &&
            styleKind != MapStyleKind.SATELLITE && styleKind != MapStyleKind.SATELLITE_DARK
        if (tilted != buildingsShown || driving != cutaway) {
            // A shadow of a wall that has faded away still looks like an obstacle.
            style.getLayer("owm-shadow")?.setProperties(visibility(if (tilted && !driving) Property.VISIBLE else Property.NONE))
        }
        if (tilted != buildingsShown) {
            buildingsShown = tilted
            if (!tilted) buildingParts.stop()
            val value = if (tilted) Property.VISIBLE else Property.NONE
            for (id in listOf("owm-canopy", BUILDINGS_3D_LAYER, "owm-transport-3d", "owm-shore", "owm-water_stream", "owm-water_river")) {
                style.getLayer(id)?.setProperties(visibility(value))
            }
            if (style.getLayer("owm-canopy") != null) {
                for (id in listOf("buildings", "water_stream", "water_river")) {
                    style.getLayer(id)?.setProperties(visibility(if (tilted) Property.NONE else Property.VISIBLE))
                }
                style.getLayer(POI_LAYER)?.setProperties(PropertyFactory.iconPadding(if (tilted) 18f else 1f))
            }
        }
        val ground = groundAllowed && groundOnline && tilted && me?.icon == null
        if (ground != groundShown) {
            groundShown = ground
            style.getLayer("owm-ground")?.setProperties(visibility(if (ground) Property.VISIBLE else Property.NONE))
        }
        if (driving != cutaway) {
            cutaway = driving
            overlays[SRC_TURN]?.enable(driving)
            style.getLayer(BUILDINGS_3D_LAYER)?.setProperties(PropertyFactory.fillExtrusionVerticalGradient(!driving))
            style.getLayer("owm-canopy")?.setProperties(PropertyFactory.fillExtrusionVerticalGradient(!driving))
            val labels = if (driving) Property.NONE else Property.VISIBLE
            for (id in GUIDANCE_HIDE) style.getLayer(id)?.setProperties(visibility(labels))
            syncPois(style)
        }
    }

    val center: LngLat get() = map.cameraPosition.target?.let { LngLat(it.longitude, it.latitude) } ?: LngLat(10.0, 51.0)
    val zoom: Double get() = map.cameraPosition.zoom

    val visibleBounds: BBox
        get() = map.projection.visibleRegion.latLngBounds.let {
            BBox(it.longitudeWest, it.latitudeSouth, it.longitudeEast, it.latitudeNorth)
        }

    /** Room the panels take from the map, in pixels (left, top, right, bottom). */
    private var padding = doubleArrayOf(0.0, 0.0, 0.0, 0.0)

    /**
     * The last place the app sent the camera to, until the user moves the map: sent there
     * again when the panels change size, so a route fitted before the sheet opened is not
     * left half under it.
     */
    private var intent: ((animate: Boolean) -> Unit)? = null

    // A resize can repeat the initial fit. A gesture or another camera target replaces it.
    private var overviewFit: ((Boolean) -> Unit)? = null
    val showingOverview: Boolean get() = intent != null && intent === overviewFit

    /** After browsing turns, restore the route fit (including a fit still animating) or the user's own view. */
    fun saveView(): () -> Unit {
        val previous = intent
        val position = map.cameraPosition
        return {
            intent = previous
            if (previous != null) previous(false) else move(CameraPosition.Builder(position), 0)
        }
    }

    /** The user moved the map by hand: the camera is theirs now. */
    fun onUserMoved() {
        intent = null
        if (cutaway) syncBuildings()
        zoomStep = null
        stopRiding()
    }

    /** Room the panels take from the map: the camera keeps what it shows clear of them. */
    fun setPadding(left: Int, top: Int, right: Int, bottom: Int) {
        val next = doubleArrayOf(left.toDouble(), top.toDouble(), right.toDouble(), bottom.toDouble())
        if (next.contentEquals(padding)) return
        paddingBefore = if (path == null) padding else shownPadding
        paddingAtMs = SystemClock.uptimeMillis()
        padding = next
        val again = intent
        if (again != null) again(false)
        else map.moveCamera(CameraUpdateFactory.newCameraPosition(CameraPosition.Builder().padding(padding).build()))
    }

    /**
     * `fly`: out and back in on the way (MapLibre's `animateCamera`), for a place far off; eased
     * otherwise. A flight zooms out a little even between two points side by side: from a whole
     * zoom level (15 after "show my location", 17 while navigating) that is the level below for
     * a moment, its tiles with their other labels, with every new position (the web app eases).
     */
    private fun move(position: CameraPosition.Builder, durationMs: Int, fly: Boolean = false) {
        zoomStep = null
        stopRiding()
        val update = CameraUpdateFactory.newCameraPosition(position.padding(padding).build())
        when {
            durationMs <= 0 -> map.moveCamera(update)
            fly -> map.animateCamera(update, durationMs)
            else -> map.easeCamera(update, durationMs)
        }
    }

    /**
     * Brings a point into the part of the map the panels leave free, if it is not in it (a
     * place tapped low on the map, that the opening sheet would cover). The zoom stays; asked
     * again when the panels change size (the sheet is still opening when this is first asked).
     */
    fun reveal(at: LngLat) {
        val go = { _: Boolean ->
            val margin = 48 * context.resources.displayMetrics.density
            val p = map.projection.toScreenLocation(LatLng(at.lat, at.lon))
            val w = map.width
            val h = map.height
            val (l, t, r, b) = padding.map { it.toFloat() }
            val inside = p.x >= l + margin && p.x <= w - r - margin && p.y >= t + margin && p.y <= h - b - margin
            if (!inside && w > 0 && h > 0) move(CameraPosition.Builder().target(LatLng(at.lat, at.lon)), 350)
        }
        // Making room for a tapped pin doesn't choose a search area.
        if (showingOverview) overviewFit = go
        intent = go
        go(true)
    }

    /** Moves the map up by as much as a card over it (pixels of the map) hides of a place's pin. */
    fun uncover(at: LngLat, left: Float, top: Float, right: Float, bottom: Float) {
        val density = context.resources.displayMetrics.density
        val pin = 16 * density
        val p = map.projection.toScreenLocation(LatLng(at.lat, at.lon))
        if (p.x < left - pin || p.x > right + pin || p.y < top - pin || p.y > bottom + pin) return
        val target = map.cameraPosition.target ?: return
        val centre = map.projection.toScreenLocation(target)
        val to = map.projection.fromScreenLocation(PointF(centre.x, centre.y + p.y - top + 2 * pin))
        intent = null
        move(CameraPosition.Builder().target(to), 300)
    }

    /** Return to the ordinary map at the last viewpoint in the terrain viewer. */
    fun leaveTerrain(at: LngLat, zoom: Double, bearing: Double) {
        intent = null
        move(CameraPosition.Builder().target(LatLng(at.lat, at.lon)).zoom(zoom).bearing(bearing).tilt(0.0), 0)
    }

    fun jumpTo(at: LngLat, zoom: Double) {
        intent = null
        move(CameraPosition.Builder().target(LatLng(at.lat, at.lon)).zoom(zoom), 0)
    }

    private fun inView(at: LatLng) = map.projection.visibleRegion.latLngBounds.contains(at)

    /** Flies to a place out of view; one in view (the position a moment ago) the camera eases to. */
    fun flyTo(at: LngLat, zoom: Double? = null, durationMs: Int = 700) {
        val go = { animate: Boolean ->
            val latLng = LatLng(at.lat, at.lon)
            val target = CameraPosition.Builder().target(latLng)
            zoom?.let { target.zoom(it) }
            move(target, if (animate) durationMs else 0, fly = !inView(latLng))
        }
        intent = go
        go(true)
    }

    /** Fits a box into the part of the map the panels leave free, with a margin. */
    fun fit(box: BBox, marginPx: Int, animate: Boolean = true, maxZoom: Double = 16.0, routePreview: Boolean = false, overview: Boolean = false) {
        // a point (or nearly): fitting it would zoom all the way in
        if (box.east - box.west < 1e-5 && box.north - box.south < 1e-5) {
            flyTo(LngLat(box.west, box.south), maxZoom)
            return
        }
        val go = { animated: Boolean ->
            val bounds = LatLngBounds.from(box.north, box.east, box.south, box.west)
            val (l, t, r, b) = padding.map { it.toInt() }
            // Above a tall directions sheet, two 56 dp margins can leave less than a
            // label's height between the pins. Keep at least 3/4 of that view for the trip.
            val vertical = if (routePreview) minOf(marginPx, (map.height.toInt() - t - b).coerceAtLeast(0) / 8) else marginPx
            // the zoom at which the box fits what the panels leave free; the camera's own
            // padding then puts the box's middle in the middle of that
            val fitted = map.getCameraForLatLngBounds(bounds, intArrayOf(l + marginPx, t + vertical, r + marginPx, b + vertical), 0.0, 0.0)
            val centred = map.getCameraForLatLngBounds(bounds, intArrayOf(0, 0, 0, 0), 0.0, 0.0)
            val middle = centred?.target
            if (fitted != null && middle != null) {
                move(
                    CameraPosition.Builder().target(middle).zoom(minOf(fitted.zoom, maxZoom)).bearing(0.0).tilt(0.0),
                    if (animated) 700 else 0,
                    fly = !inView(middle),
                )
            }
        }
        if (overview) overviewFit = go
        intent = go
        go(animate)
    }

    /** The [intent] of [follow] and when its move is over (`uptimeMillis`). */
    private var followed: ((animate: Boolean) -> Unit)? = null
    private var followedUntilMs = 0L

    /**
     * Follow the position from above or from behind it along the route. What comes in between
     * (the turn banner grows or shrinks with the same fix, a tap) doesn't cut the way there
     * short: the camera goes on for the time left. A jump would skip the way to this position,
     * a stop would wait for the next one.
     */
    fun follow(
        at: LngLat,
        bearing: Double?,
        zoom: Double,
        tilt: Double,
        durationMs: Int = 900,
        onArrive: () -> Unit = {},
    ) {
        followedUntilMs = SystemClock.uptimeMillis() + durationMs
        val arrival = object : MapLibreMap.CancelableCallback {
            override fun onCancel() = Unit
            override fun onFinish() { if (intent != null && intent === followed) onArrive() }
        }
        val go = { _: Boolean ->
            val position = CameraPosition.Builder().target(LatLng(at.lat, at.lon)).zoom(zoom).tilt(tilt)
            bearing?.let { position.bearing(it) }
            stopRiding()
            zoomStep = null
            val update = CameraUpdateFactory.newCameraPosition(position.padding(padding).build())
            val left = (followedUntilMs - SystemClock.uptimeMillis()).toInt()
            if (left > 0) map.easeCamera(update, left, arrival) else map.moveCamera(update)
        }
        followed = go
        intent = go
        // Set the paint before the camera starts its flight. Waiting for
        // idle can leave the first frames after recentering behind a roof.
        if (tilt > TILT_3D && me?.icon != null && !cutaway) syncBuildings(entering = true)
        go(true)
    }

    /** MapLibre stops the camera on every tap: on to the position it was following. */
    fun onTapped() {
        if (path == null && intent === followed && SystemClock.uptimeMillis() < followedUntilMs) intent?.invoke(true)
    }

    fun resetNorth() {
        intent = null
        move(CameraPosition.Builder().bearing(0.0).tilt(0.0), 400)
    }

    // Two quick button taps should move two full levels, even while the first is
    // still animating. A late cancellation must only clear the step it belonged to.
    private var zoomStep: ZoomStep? = null
    private inner class ZoomStep(val level: Double) : MapLibreMap.CancelableCallback {
        override fun onFinish() { if (zoomStep === this) zoomStep = null }
        override fun onCancel() = onFinish()
    }

    /** A pinch tracks the focus point immediately. Buttons ease around the centre. */
    fun zoomBy(delta: Double, focus: PointF? = null, animate: Boolean = true) {
        intent = null
        if (!animate || focus != null) {
            zoomStep = null
            val update = if (focus == null) CameraUpdateFactory.zoomBy(delta)
            else CameraUpdateFactory.zoomBy(delta, android.graphics.Point(focus.x.toInt(), focus.y.toInt()))
            map.moveCamera(update)
            return
        }
        val target = ((zoomStep?.level ?: zoom) + delta).coerceIn(map.minZoomLevel, map.maxZoomLevel)
        val step = ZoomStep(target)
        zoomStep = step
        map.easeCamera(CameraUpdateFactory.zoomTo(target), 180, step)
    }

    /**
     * Moves the map by pixels, as a finger dragging it would (the car's screen sends no touches).
     *
     * Not with MapLibre's own `scrollBy`: it tells none of the camera's listeners, so nothing
     * would load for the place the map was dragged to. This goes where that one goes.
     */
    fun scrollBy(dx: Float, dy: Float, durationMs: Int = 0) {
        intent = null
        // a glide under way ends where it is now: `cameraPosition` is a frame behind it until then
        map.cancelTransitions()
        // a tilted map ends at the horizon, and beyond it the way leads back: MapLibre stops at
        // three quarters of the way there (its `Transform::moveBy`, the camera 1.5 heights away)
        val horizon = 1.5 * map.height / tan(Math.toRadians(map.cameraPosition.tilt))
        val part = min(1.0, 0.75 * horizon / hypot(dx, dy)).toFloat()
        // from the target's own pixel: the middle worked out from the view's size can be half a
        // pixel beside it (MapLibre rounds), and a drag of many steps would add that up
        val from = map.projection.toScreenLocation(map.cameraPosition.target ?: return)
        val to = map.projection.fromScreenLocation(PointF(from.x - dx * part, from.y - dy * part))
        move(CameraPosition.Builder().target(to), durationMs)
    }

    fun toLngLat(point: PointF): LngLat = map.projection.fromScreenLocation(point).let { LngLat(it.longitude, it.latitude) }

    /** The start, stop or destination pin under a finger, if there is one. */
    fun waypointAt(point: PointF): WaypointHit? {
        if (markers.isEmpty()) return null
        val slop = 14 * context.resources.displayMetrics.density
        val box = RectF(point.x - slop, point.y - slop, point.x + slop, point.y + slop)
        return map.queryRenderedFeatures(box, LAYER_MARKERS).firstNotNullOfOrNull { f ->
            val role = f.getStringProperty("role")
            val id = f.getStringProperty("id")
            if (id != null && role in DRAGGABLE_ROLES) WaypointHit(id, role) else null
        }
    }

    /** Moves a pin with the finger (`at` null: back where it was, the drag was called off). */
    fun dragMarker(hit: WaypointHit, at: LngLat?) {
        dragged = at?.let { hit to it }
        overlays[SRC_MARKERS]?.setGeoJson(markerFeatures())
    }

    /** What is under a tap: our own things first, then a named place of the basemap. */
    fun hitTest(point: PointF): MapTap {
        val slop = 14 * context.resources.displayMetrics.density
        val box = RectF(point.x - slop, point.y - slop, point.x + slop, point.y + slop)
        // A direct hit on the blue dot wins even over another marker.
        if (me != null && map.queryRenderedFeatures(point, LAYER_ME_DOT).isNotEmpty()) return MapTap.MyLocation
        if (markers.isNotEmpty()) {
            map.queryRenderedFeatures(box, LAYER_MARKERS).firstOrNull()?.getStringProperty("id")?.let { return MapTap.Marker(it) }
        }
        if (trafficVisible && events.isNotEmpty()) {
            map.queryRenderedFeatures(box, LAYER_EVENT_POINTS, LAYER_EVENT_POINTS_MINOR, LAYER_EVENT_LINES).firstOrNull()
                ?.getStringProperty("id")?.let { return MapTap.Event(it) }
        }
        // (a tap right on another place's icon means that one, also with a saved place beside it)
        val onSaved = saved.isNotEmpty() &&
            (map.queryRenderedFeatures(point, LAYER_SAVED, LAYER_SAVED_NAMES).isNotEmpty() || map.queryRenderedFeatures(point, *POI_LAYERS).isEmpty())
        if (onSaved) {
            // (their icons are close together in a town: the one nearest to the finger)
            map.queryRenderedFeatures(box, LAYER_SAVED, LAYER_SAVED_NAMES).minByOrNull { f ->
                val at = f.geometry() as? Point ?: return@minByOrNull Double.MAX_VALUE
                val p = map.projection.toScreenLocation(LatLng(at.latitude(), at.longitude()))
                hypot(p.x - point.x, p.y - point.y).toDouble()
            }?.getStringProperty("id")?.let { return MapTap.Saved(it) }
        }
        if (routes.size > 1) {
            map.queryRenderedFeatures(box, LAYER_ROUTE_ALT).firstOrNull()
                ?.getNumberProperty("index")?.let { return MapTap.AlternativeRoute(it.toInt()) }
        }
        if (airStations != null) {
            map.queryRenderedFeatures(box, LAYER_AIR).firstOrNull()?.getStringProperty("id")?.let { return MapTap.Air(it) }
        }
        // Allow a finger's imprecision without stealing taps on nearby interactive overlays.
        if (me != null && map.queryRenderedFeatures(box, LAYER_ME_DOT).isNotEmpty()) return MapTap.MyLocation
        streetServer?.let { server ->
            // A finger can intersect several dots and the line underneath. Pick the closest
            // dot on screen, even on a tilted map. Ignore retired features during a refresh.
            val picture = map.queryRenderedFeatures(box, LAYER_STREET_PICTURES)
                .mapNotNull { viewpoints[it.getStringProperty("id")] }
                .minByOrNull {
                    val p = map.projection.toScreenLocation(LatLng(it.lngLat[1], it.lngLat[0]))
                    hypot(p.x - point.x, p.y - point.y)
                }
            if (picture != null) return MapTap.Viewpoint(picture, server)
            if (map.queryRenderedFeatures(box, LAYER_STREET_HIT).isNotEmpty()) return MapTap.StreetPhoto
        }
        for (f in map.queryRenderedFeatures(box, *POI_LAYERS)) {
            val at = f.geometry() as? Point ?: continue
            val name = poiLabel(f.properties(), labelLanguage) ?: continue
            return MapTap.Poi(
                name, LngLat(at.longitude(), at.latitude()), poiText(f.properties(), "kind"), poiText(f.properties(), "overture"),
            )
        }
        // the waymarked routes and transit lines there (their layers are only in the style
        // while switched on); transit lines only right under the finger: buses run along most
        // streets, a tap next to one means the spot
        if (styleLayers.hiking || styleLayers.cycling || styleLayers.transit) {
            val features = buildList {
                if (styleLayers.hiking || styleLayers.cycling) {
                    addAll(map.queryRenderedFeatures(box, "owm-routes-hiking", "owm-routes-cycling"))
                }
                if (styleLayers.transit) {
                    val near = 4 * context.resources.displayMetrics.density
                    val lineBox = RectF(point.x - near, point.y - near, point.x + near, point.y + near)
                    addAll(map.queryRenderedFeatures(lineBox, *TRANSIT_LINE_LAYERS))
                }
            }
            val named = waymarkedRoutes(features.map { f -> ROUTE_PROPERTIES.associateWith { poiText(f.properties(), it) } })
            if (named.isNotEmpty()) return MapTap.Routes(named, toLngLat(point))
        }
        // a town's name: only where it is drawn (with room around it, a tap next to a big label
        // meant the spot)
        for (f in map.queryRenderedFeatures(point, *PLACE_LABELS)) {
            val at = f.geometry() as? Point ?: continue
            val name = poiLabel(f.properties(), labelLanguage) ?: continue
            return MapTap.Label(name, LngLat(at.longitude(), at.latitude()))
        }
        return MapTap.Nothing
    }
}

private val ROUTE_PROPERTIES = listOf("name", "ref", "route", "network", "id", "g", "m", "refs")

private fun poiText(properties: JsonObject?, key: String): String? =
    properties?.get(key)?.takeIf { it.isJsonPrimitive }?.asString?.takeIf { it.isNotBlank() }

/** The label of a place of the basemap as the map shows it: in the map's language first. */
internal fun poiLabel(properties: JsonObject?, language: String?): String? =
    language?.let { poiText(properties, "name:$it") } ?: poiText(properties, "name")

private val FlowLevel.wire: String
    get() = when (this) {
        FlowLevel.FREE -> "free"
        FlowLevel.MODERATE -> "moderate"
        FlowLevel.SLOW -> "slow"
        FlowLevel.JAM -> "jam"
        FlowLevel.CLOSED -> "closed"
    }
