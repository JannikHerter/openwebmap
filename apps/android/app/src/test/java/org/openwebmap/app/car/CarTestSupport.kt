package org.openwebmap.app.car

import android.graphics.PointF
import android.graphics.Rect
import android.os.Looper
import androidx.car.app.HandshakeInfo
import androidx.car.app.OnDoneCallback
import androidx.car.app.Screen
import androidx.car.app.model.Action
import androidx.car.app.model.ActionStrip
import androidx.car.app.model.ItemList
import androidx.car.app.model.Row
import androidx.car.app.testing.ScreenController
import androidx.car.app.testing.TestCarContext
import androidx.car.app.testing.TestScreenManager
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.putJsonArray
import org.junit.After
import org.junit.Before
import org.junit.runner.RunWith
import org.openwebmap.app.AppContainer
import org.openwebmap.app.OwmApp
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.model.CongestionSpan
import org.openwebmap.app.core.nav.traveledPart
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.location.LocationProvider
import org.openwebmap.app.map.MePuck
import org.openwebmap.app.map.RideView
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import java.io.File
import java.util.concurrent.TimeUnit

/** In front of Cologne Cathedral: where the car "is" (the start of the recorded route). */
val COLOGNE = LngLat(6.9583, 50.9413)
val RUDOLFPLATZ = Place(id = "test:rudolfplatz", name = "Rudolfplatz", lngLat = LngLat(6.940605, 50.936596), address = "50674 Köln")

/**
 * The gateway's answers recorded from a real stack. The files are the ones of the on-device UI
 * tests (androidTest/assets/fixtures): one set of recordings for both kinds of tests.
 */
private fun fixture(name: String) = File("src/androidTest/assets/fixtures/$name").readText()

/**
 * Canned answers instead of a server: search knows "Rudolfplatz", every route is the recorded
 * one from the cathedral to Rudolfplatz (with itself as the one alternative).
 */
class FakeHttp : Http {
    /** "GET /api/search/api q=rudolf", in the order asked. */
    val requests = ArrayList<String>()

    /** No connection: every request fails. */
    var offline = false

    /** What the router answers instead of the recorded route (an error of Valhalla's). */
    var routeAnswer: HttpResponse? = null
    var speedLimits: String = """{"edges":[]}"""
    var nearbyAnswer: String = fixture("nearby-fuel.json")

    /** Fast chargers along the route: one at the end of every stretch asked about (else the service fails). */
    var chargersAlong = false

    /** The trip's time without live traffic (its baseline): the live one is slower by the difference. */
    var usualTimeS: Double? = null

    /** Traffic in the map's view: the recorded speeds and reports of Utrecht (else none). */
    var liveTraffic = false

    val routes: String by lazy {
        val trip = Json.parseToJsonElement(fixture("route-car.json")).jsonObject.getValue("trip")
        buildJsonObject {
            put("trip", trip)
            putJsonArray("alternates") { add(buildJsonObject { put("trip", trip) }) }
        }.toString()
    }

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse {
        val q = query.firstOrNull { it.first == "q" }?.second.orEmpty()
        requests += "GET $path q=$q"
        // a little latency, as a network has: loading states get shown
        delay(30)
        if (offline) throw ApiException("offline")
        val body = when {
            path == "/api/search/api" && q.lowercase().startsWith("rudolf") -> fixture("search-rudolfplatz.json")
            path == "/api/search/api" -> """{"features":[]}"""
            path == "/api/search/reverse" && query.any { it.first == "osm_tag" } -> nearbyAnswer
            // the recorded traffic of Utrecht (the core tests' fixtures) for any view
            path == "/api/traffic/v1/events" && liveTraffic -> File("src/test/resources/fixtures/traffic/events-brief-utrecht.json").readText()
            path == "/api/traffic/v1/flow/shapes" && liveTraffic -> File("src/test/resources/fixtures/traffic/flow-shapes-utrecht.json").readText()
            path == "/api/traffic/v1/flow/speeds" && liveTraffic -> File("src/test/resources/fixtures/traffic/flow-speeds-utrecht.json").readText()
            path.startsWith("/api/traffic/v1/events") -> """{"type":"FeatureCollection","features":[]}"""
            path == "/api/places/v1/charging/along" && chargersAlong -> {
                val end = org.openwebmap.app.core.geo.decodePolyline(query.first { it.first == "line" }.second, 5).last()
                """{"locations":[{"id":"c${requests.size}","name":"Charger ${requests.size}","lngLat":[${end.lon},${end.lat}],"connectors":[{"plug":"ccs","powerKw":150,"dc":true,"total":4}],"source":"bnetza"}],"fetched":{}}"""
            }
            else -> return HttpResponse(404, "Not found")
        }
        return HttpResponse(200, body)
    }

    override suspend fun postJson(path: String, body: String): HttpResponse {
        requests += "POST $path"
        delay(30)
        if (offline) throw ApiException("offline")
        return when (path) {
            "/api/route/route" -> routeAnswer ?: HttpResponse(
                200,
                usualTimeS?.takeIf { "\"current\"" !in body }?.let { org.openwebmap.app.testing.withTripTime(routes, it) } ?: routes,
            )
            "/api/route/trace_attributes" -> HttpResponse(200, if ("edge.speed_limit" in body) speedLimits else """{"edges":[]}""")
            "/api/route/trace_route" -> HttpResponse(200, """{"trip":{"summary":{"time":400}}}""")
            else -> HttpResponse(404, "Not found")
        }
    }
}

/** A device whose position and location access the test decides. */
class FakeLocation(at: LngLat? = COLOGNE) : LocationProvider {
    private val flow = MutableSharedFlow<Fix>(replay = 1, extraBufferCapacity = 64)
    private var last: Fix? = null
    override val fixes: SharedFlow<Fix> = flow
    override var hasPermission = true
    override var isEnabled = true
    var permissionChanges = 0

    init {
        at?.let { emit(Fix(it, speedMps = 0.0, accuracyM = 5.0)) }
    }

    fun emit(fix: Fix) {
        last = fix
        flow.tryEmit(fix)
    }

    override fun onPermissionChanged() {
        permissionChanges++
    }

    override fun lastKnown(): Fix? = last.takeIf { hasPermission }
}

/** The map as a notebook: what it was last told to show, and where its camera was sent. */
class RecordingRenderer : CarMapRenderer {
    sealed interface Camera {
        data class Follow(val at: LngLat, val bearing: Double, val zoom: Double, val tilt: Double, val animate: Boolean) : Camera
        data class Fit(val box: BBox) : Camera
    }

    override var listener: CarMapRenderer.Listener? = null
    var style: Triple<Boolean, String, String>? = null
        private set
    var offline = false
        private set
    var offlineMap: String? = null
        private set
    var routes: List<Route> = emptyList()
        private set
    var selected = 0
    var routeUpdates = 0
    var congestion: List<CongestionSpan> = emptyList()
        private set
    /** The driven part of the last position on the route (null: none given with the last call). */
    var traveled: List<LngLat>? = null
        private set
    var markers: List<Pair<Place, String>> = emptyList()
        private set
    var me: MePuck? = null
        private set
    var padding: List<Int>? = null
        private set
    var camera: Camera? = null
    var cameraMoves = 0
    var zoomedBy = 0.0
    var zoomAnimated = false
    var destroyed = false

    /** The host gave a surface and the map on it has loaded. */
    fun ready(width: Int = 800, height: Int = 480, area: Rect = Rect(0, 0, width, height)) {
        listener?.onMapReady()
        listener?.onAreaChanged(width, height, area)
    }

    override fun setStyle(dark: Boolean, serverUrl: String, language: String, offlineMap: String?, offline: Boolean) {
        style = Triple(dark, serverUrl, language)
        this.offline = offline
        this.offlineMap = offlineMap
    }

    override fun setRoutes(routes: List<Route>, selected: Int) {
        this.routes = routes
        this.selected = selected
        routeUpdates++
    }

    var routeGaps: List<List<LngLat>> = emptyList()
        private set

    override fun setRouteGaps(gaps: List<List<LngLat>>) {
        routeGaps = gaps
    }

    override fun setCongestion(spans: List<CongestionSpan>) {
        congestion = spans
    }

    var turnArrow: List<LngLat> = emptyList()
        private set

    override fun setTurn(points: List<LngLat>) {
        turnArrow = points
    }

    override fun setTraveled(shape: List<LngLat>?, snap: Snap?) {
        traveled = if (shape != null && snap != null) traveledPart(shape, snap) else null
    }

    override fun setMarkers(markers: List<Pair<Place, String>>) {
        this.markers = markers
    }

    var flow: List<org.openwebmap.app.core.api.FlowSegment> = emptyList()
        private set
    var events: List<org.openwebmap.app.core.model.TrafficEvent> = emptyList()
        private set

    override fun setTraffic(flow: List<org.openwebmap.app.core.api.FlowSegment>, events: List<org.openwebmap.app.core.model.TrafficEvent>) {
        this.flow = flow
        this.events = events
    }

    /** The camera came to rest over this view. */
    fun viewChanged(bounds: BBox, zoom: Double) = listener?.onViewChanged(bounds, zoom)

    override fun setMe(puck: MePuck?) {
        me = puck
    }

    override fun setPadding(left: Int, top: Int, right: Int, bottom: Int) {
        padding = listOf(left, top, right, bottom)
    }

    override fun follow(at: LngLat, bearing: Double, zoom: Double, tilt: Double, animate: Boolean) {
        camera = Camera.Follow(at, bearing, zoom, tilt, animate)
        cameraMoves++
    }

    var rideView: RideView? = null
    var rideShape: List<LngLat>? = null
    override fun ride(view: RideView, shape: List<LngLat>, animate: Boolean) {
        rideView = view
        rideShape = shape
        follow(view.at, if (view.northUp) 0.0 else view.heading ?: 0.0, view.zoom, view.tilt, animate)
    }

    override fun stopFollowing() {
        rideView = null
        rideShape = null
        if (camera is Camera.Follow) camera = null
    }

    override fun fit(box: BBox, animate: Boolean) {
        camera = Camera.Fit(box)
        cameraMoves++
    }

    override fun zoomBy(delta: Double, focus: PointF?, animate: Boolean) {
        zoomedBy += delta
        zoomAnimated = animate
    }

    override fun destroy() {
        destroyed = true
    }
}

private val done = object : OnDoneCallback {}

/** Presses a button or row as the host would for the driver. */
fun Action.click() = checkNotNull(onClickDelegate).sendClick(done)
fun Row.click() = checkNotNull(onClickDelegate).sendClick(done)
val ItemList.rows: List<Row> get() = items.map { it as Row }
val ActionStrip.titles: List<String> get() = actions.map { it.title?.toString().orEmpty() }

/**
 * A car session's surroundings without a car: the app with canned server answers and a
 * position the test sets, the library's test host, and a map that only takes notes.
 */
@RunWith(RobolectricTestRunner::class)
abstract class CarTest {
    protected val app: OwmApp get() = ApplicationProvider.getApplicationContext()
    protected lateinit var http: FakeHttp
    protected lateinit var location: FakeLocation
    protected lateinit var container: AppContainer
    protected lateinit var carContext: TestCarContext
    protected lateinit var renderer: RecordingRenderer
    protected lateinit var env: CarEnv
    protected open val compute: CoroutineDispatcher get() = Dispatchers.Main.immediate

    /** What a coroutine died of: it would otherwise only be printed, and the test pass. */
    private val crashes = ArrayList<Throwable>()
    private var formerHandler: Thread.UncaughtExceptionHandler? = null

    @After
    fun noCrashes() {
        Thread.setDefaultUncaughtExceptionHandler(formerHandler)
        crashes.firstOrNull()?.let { throw AssertionError("a coroutine crashed", it) }
    }

    @Before
    fun setUpCar() {
        formerHandler = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { _, e -> crashes += e }
        http = FakeHttp()
        location = FakeLocation()
        // connected, as a car with a phone usually is (Robolectric reports no network)
        container = AppContainer(app, http, location, onlineOverride = true, compute = compute)
        app.containerOverride = container
        // the voice is the phone's business; a test has no speech engine to wait for
        container.settings.update { it.copy(voiceMuted = true) }
        carContext = TestCarContext.createCarContext(app)
        apiLevel(7)
        renderer = RecordingRenderer()
        env = CarEnv(carContext, container, CarMap(renderer, container.settings) { container.strings.language })
    }

    /** The car API level of the host the tests pretend to be connected to. */
    protected fun apiLevel(level: Int) = carContext.updateHandshakeInfo(HandshakeInfo("org.openwebmap.test", level))

    /** Lets what is due happen (coroutines on the main thread), after `ms` of the test's clock. */
    protected fun idle(ms: Long = 0) {
        val looper = shadowOf(Looper.getMainLooper())
        if (ms > 0) looper.idleFor(ms, TimeUnit.MILLISECONDS) else looper.idle()
    }

    /** Puts a screen on the car's display. */
    protected fun <T : Screen> show(screen: T): T {
        ScreenController(screen).moveToState(Lifecycle.State.RESUMED)
        idle()
        return screen
    }

    protected val screens: TestScreenManager get() = carContext.getCarService(TestScreenManager::class.java)

    /** The recorded routes (the route and its alternative), as the router hands them out. */
    protected fun routes(): List<Route> =
        runBlocking { container.router.routes(listOf(COLOGNE, RUDOLFPLATZ.lngLat), TravelMode.CAR, RouteOptions()) }

    /** A trip as the phone starts it; the car has to pick it up. */
    protected fun startTrip(route: Route = routes().first()) {
        // on the road where the route begins (the search's centre, where the phone is
        // otherwise, is a square 57 m beside it: no turn is shown for a position beside the
        // route)
        location.emit(Fix(route.shape.first(), speedMps = 0.0, accuracyM = 5.0))
        container.navigation.start(route, listOf(env.myLocation(route.shape.first()), RUDOLFPLATZ), RouteOptions())
        idle()
    }

    protected fun driveTo(at: LngLat, speedMps: Double = 10.0) {
        location.emit(Fix(at, speedMps = speedMps, accuracyM = 5.0))
        idle()
    }
}
