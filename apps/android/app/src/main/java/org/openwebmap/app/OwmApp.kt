package org.openwebmap.app

import android.app.Application
import android.content.Context
import android.util.Log
import androidx.core.content.edit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.dropWhile
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.first
import okhttp3.Call
import org.openwebmap.app.core.api.FollowAnswer
import org.openwebmap.app.core.api.FollowedTrip
import org.openwebmap.app.core.api.TransitException
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.withRecent
import org.openwebmap.app.core.nav.PARKED_ID
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.regionNear
import org.openwebmap.app.core.offline.AREA_RETRY_MS
import org.openwebmap.app.core.offline.RouteAreaStore
import org.openwebmap.app.location.anyFix
import org.openwebmap.app.location.ageMs
import org.openwebmap.app.data.Connectivity
import org.openwebmap.app.data.Images
import org.openwebmap.app.data.OfflineEngine
import org.openwebmap.app.data.OfflineStore
import org.openwebmap.app.core.offline.RoutingHttp
import org.openwebmap.app.core.offline.SearchEngine
import org.openwebmap.app.core.offline.SearchHttp
import org.openwebmap.app.core.offline.search.AreaSearch
import org.openwebmap.app.core.offline.search.OfflineGeocoder
import org.openwebmap.app.data.OfflineSearchRegions
import org.openwebmap.app.data.mapHttpClient
import org.openwebmap.app.map.ArchiveVersions
import org.openwebmap.app.map.ContourCalls
import org.openwebmap.app.map.terrainDem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.openwebmap.app.core.api.Geocoder
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.PlacesApi
import org.openwebmap.app.core.api.ChargingApi
import org.openwebmap.app.core.api.AlongCharging
import org.openwebmap.app.core.api.ParkingApi
import org.openwebmap.app.core.live.LiveSharing
import org.openwebmap.app.data.LivePrefs
import org.openwebmap.app.data.ReviewKeys
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.api.TransitApi
import org.openwebmap.app.core.nav.CoreDrive
import org.openwebmap.app.core.nav.KnownTraffic
import org.openwebmap.app.core.nav.NavigationSession
import org.openwebmap.app.core.nav.OldDrive
import org.openwebmap.app.core.nav.phoneExclusions
import org.openwebmap.app.data.AndroidStrings
import org.openwebmap.app.data.OkHttpApi
import org.openwebmap.app.data.RequestServer
import org.openwebmap.app.data.PlaceStore
import org.openwebmap.app.data.Settings
import org.openwebmap.app.location.HeadingSource
import org.openwebmap.app.location.LocationProvider
import org.openwebmap.app.location.LocationSource
import org.openwebmap.app.nav.NavigationController
import org.openwebmap.app.nav.TtsVoice
import org.openwebmap.app.parking.ParkingReminder

/**
 * Everything that lives as long as the process, built by hand (no DI framework: there is one
 * of each). The phone UI and the Android Auto screens share it, so a trip started on one
 * shows on the other.
 */
class AppContainer(
    context: Context,
    httpOverride: Http? = null,
    locationOverride: LocationProvider? = null,
    /** Tests: the connection as they need it, and their own folder of downloaded regions. */
    onlineOverride: Boolean? = null,
    offlineDirOverride: java.io.File? = null,
    /** CPU work for the UI. Car tests run it on Robolectric's virtual clock. */
    val compute: CoroutineDispatcher = Dispatchers.Default,
) {
    internal suspend fun ensureServer(server: String) {
        currentCoroutineContext().ensureActive()
        if (server != settings.serverUrl) throw CancellationException("Request belongs to a previous server")
    }

    /**
     * A worker can start, send another request or finish before the UI observes a change
     * of server. Check both ends of the dispatch and carry the server through child calls.
     * An exception can still reach Main after a new keystroke or trip cancels the old job.
     */
    internal suspend fun <T> computeForServer(server: String, work: suspend CoroutineScope.() -> T): T {
        val result = try {
            withContext(compute + RequestServer(server)) {
                ensureServer(server)
                work()
            }
        } catch (e: Exception) {
            ensureServer(server)
            throw e
        }
        ensureServer(server)
        return result
    }

    /**
     * An error nobody expected (an answer in a shape we didn't foresee) ends the job it
     * happened in, not the app: a trip under way keeps its route and its voice.
     */
    private val unexpected = CoroutineExceptionHandler { _, e -> Log.e("OpenWebMap", "unexpected error", e) }
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + unexpected)
    val settings = Settings(context)
    val strings = AndroidStrings(context, settings)
    val http: Http = httpOverride ?: OkHttpApi { settings.serverUrl }

    /** What the server has data for (`servedRegion`). */
    val region = context.getSharedPreferences("region", Context.MODE_PRIVATE).let { store ->
        org.openwebmap.app.core.api.RegionStore(http, { store.getString("served", null) }) { store.edit { putString("served", it) } }
    }

    /** The builds of the server's tile archives the maps read (see `ArchiveVersions`). */
    val archiveVersions: ArchiveVersions by lazy { ArchiveVersions.of(context) }

    /** The one HTTP client of every map view (phone and car): see `mapHttpClient` and `ContourCalls`. */
    val mapHttp: Call.Factory by lazy { ContourCalls(mapHttpClient({ settings.serverUrl }, archiveVersions)) { terrainDem(http, it) } }

    /** Android's view of the connection, and the regions downloaded for when there is none. */
    val connectivity = Connectivity(context, onlineOverride)
    private val offlineEngine = OfflineEngine(context)

    /** The search indexes of the downloaded regions (ADR 0014). */
    val offlineSearch: OfflineSearchRegions =
        OfflineSearchRegions({ offline.installed.value }, { offline.searchFile(it) }, onDamaged = { offline.dropSearch(it) })

    // a region was deleted or replaced: the routing engine and the search let go of its files,
    // or the storage would not get the space back while the app runs
    private val onRegionRemoved = {
        offlineEngine.closeIfGone()
        offlineSearch.closeGone()
    }
    val offline: OfflineStore = OfflineStore(
        context, http, http as? FileDownloads, scope,
        dir = offlineDirOverride ?: java.io.File(context.getExternalFilesDir(null) ?: context.filesDir, "offline"),
        onRemoved = onRegionRemoved,
        downloadContext = { if (settings.prefs.value.regionWifiOnly) connectivity.wifiDownload() else kotlin.coroutines.EmptyCoroutineContext },
        serverOf = { settings.serverUrl },
    )

    /**
     * The areas around recent routes (`core/offline/RouteAreaStore.kt`): downloaded when a trip by car
     * starts that no region holds, for its detours without a connection.
     */
    val routeAreas = RouteAreaStore(
        http,
        http as? FileDownloads,
        scope,
        offlineDirOverride?.let { java.io.File(it.parentFile, "${it.name}-areas") }
            ?: java.io.File(context.getExternalFilesDir(null) ?: context.filesDir, "areas"),
        onRemoved = { offlineEngine.closeIfGone() },
        serverOf = { settings.serverUrl },
        unmetered = connectivity::unmetered,
        reserve = offline::reserve,
    )

    /** What the phone can draw maps and find routes from: the regions and the route areas. */
    fun offlineAll(): List<OfflineRegion> = offline.installed.value + routeAreas.areas.value.map { it.region }

    /** The map file of a region or area. */
    fun mapFileOf(region: OfflineRegion): java.io.File = if (region.isArea) routeAreas.mapFile(region) else offline.mapFile(region)

    /** Offline mode is on, or the phone has no connection: maps and routes come from the phone. */
    val offlineActive: Boolean get() = settings.prefs.value.offline || !connectivity.online.value

    /** The map file of the downloaded region where the phone is, while offline; null otherwise. */
    fun offlineMapHere(): String? {
        if (!offlineActive) return null
        val at = location.anyFix()?.lngLat ?: return null
        // the region the phone is in, or the nearest one (the server's map shows nothing now)
        return regionNear(offlineAll(), at)?.let { mapFileOf(it).path }
    }

    /**
     * `offlineMapHere` as it changes: with offline mode, the connection, a region arriving or
     * going, and the position (the first one, and driving from one region into another). For a
     * map that follows the position, as the car's does.
     */
    val offlineMapChanges: Flow<String?> by lazy {
        combine(
            settings.prefs.map { it.offline }.distinctUntilChanged(),
            connectivity.online,
            combine(offline.installed, routeAreas.areas) { _, _ -> },
            // which region the position is in, not every position
            location.fixes.map { fix -> regionNear(offlineAll(), fix.lngLat)?.files }.onStart { emit(null) }.distinctUntilChanged(),
        ) { _, _, _, _ -> offlineMapHere() }.distinctUntilChanged()
    }

    /** `offlineActive` as it changes (offline mode switched, the connection gone or back). */
    val offlineActiveChanges: Flow<Boolean> by lazy {
        combine(settings.prefs.map { it.offline }.distinctUntilChanged(), connectivity.online) { _, _ -> offlineActive }.distinctUntilChanged()
    }

    /** Search: the server, or the phone's regions when it doesn't answer or offline mode is on. */
    val searchHttp = SearchHttp(
        http,
        engine = OfflineGeocoder(offlineSearch).let { g -> SearchEngine(g::answer) },
        hasIndex = offlineSearch::hasIndex,
        areaSearch = AreaSearch({ routeAreas.areas.value.map { it.region } }, routeAreas::mapFile),
        connected = { connectivity.online.value },
        offlineFirst = { offlineActive },
        serverOf = { settings.serverUrl },
    )
    val geocoder = Geocoder(searchHttp, searchHttp::answersOnPhone, searchHttp.serverOnly, strings::nearStreet) { strings.language }

    /** The server's search alone, never the phone's regions: what the user asks the server for explicitly (a timeline visit's name). */
    val serverGeocoder = Geocoder(searchHttp.serverOnly, nearStreet = strings::nearStreet) { strings.language }
    val traffic = TrafficApi(http)

    /** The traffic last heard of around a trip: shown and avoided while nothing is heard. */
    private val knownTraffic = KnownTraffic()
    internal val routingHttp = RoutingHttp(
        http,
        regions = ::offlineAll,
        tilesOf = { (if (it.isArea) routeAreas.routingFile(it) else offline.routingFile(it)).takeIf(java.io.File::isFile) },
        engine = offlineEngine,
        offlineFirst = { offlineActive },
        serverOf = { settings.serverUrl },
        avoid = { from -> phoneExclusions(knownTraffic.closures(), from) },
    )
    val router = Router(
        routingHttp,
        { strings.locale },
        traffic,
        strings::arriveAtStop,
    )
    val charging = ChargingApi(http) { clock() }
    fun alongCharging(fallbackName: String) =
        if (offlineActive || searchHttp.answersOnPhone()) null else AlongCharging(charging, fallbackName)

    val parking = ParkingApi(http) { clock() }
    val occupancy = org.openwebmap.app.core.api.OccupancyApi(http)
    val fuel = org.openwebmap.app.core.api.FuelApi(http) { clock() }
    val lez = org.openwebmap.app.core.api.LezZones(http) { settings.serverUrl }
    val junctions = org.openwebmap.app.core.trip.JunctionNetworks(http) { settings.serverUrl }
    val transit = TransitApi(http) { strings.language }
    val placeInfo = PlacesApi(http) { strings.language }
    val reviewKeys = ReviewKeys(context)
    val images = Images(http) { settings.serverUrl }
    val places = PlaceStore(context, scope)

    /** Search picks and navigation starts on the phone and Android Auto share one Recent list. */
    fun recordRecent(place: Place) {
        // (the parked car has its own place on the start screen)
        if (settings.prefs.value.rememberRecent && place.id != PARKED_ID) places.update { it.copy(recent = withRecent(it.recent, place)) }
    }

    val location: LocationProvider = locationOverride ?: LocationSource(context, scope)
    val heading = HeadingSource(context)

    /** The time of day, for what is shown as "still to come" (a test names the time of its recordings). */
    var clock: () -> Long = System::currentTimeMillis

    /** How fast a simulated drive goes, in multiples of the route's own speed (tests go faster). */
    var simulationSpeedup = 4.0

    /** Ask to show notifications when navigation starts (UI tests can't answer system dialogs). */
    var askForNotifications = true
    private val voice = TtsVoice(context, { strings.locale }) { settings.prefs.value.guidanceVoice }
    /** The maps on the screens, for landmarks at turns. */
    val mapPois = org.openwebmap.app.map.MapPois()
    private val navigationSession = NavigationSession(
        scope, router, traffic, strings, voice, knownTraffic,
        trafficKnown = { !offlineActive },
        rulesOf = { route, places -> if (settings.prefs.value.sharedNavigationRules) CoreDrive(route, places) else OldDrive(route, places) },
    ).also { it.landmarks = mapPois }

    /** The recorded drives (off until switched on, docs/android.md#recorded-drives). */
    val drives = org.openwebmap.app.data.DriveStore(java.io.File(context.noBackupFilesDir, "drives"))
    val navigation = NavigationController(
        context, scope, navigationSession, location, voice, settings,
        org.openwebmap.app.nav.DriveRecorder(scope, drives) { strings.language },
    )

    /** The trip by public transport somebody is on. */
    val following = org.openwebmap.app.nav.TripFollower(
        scope,
        object : org.openwebmap.app.nav.TripQuestions {
            override suspend fun follow(trip: FollowedTrip) =
                computeForServer(trip.server) { transit.follow(trip, clock()) }

            override suspend fun withChances(trip: FollowedTrip, answer: FollowAnswer): FollowAnswer {
                val asked = answer.plan?.chances ?: return answer
                // (without them the times are as useful as before)
                val known = try {
                    computeForServer(trip.server) { transit.chances(asked) }
                } catch (_: TransitException) {
                    emptyMap()
                }
                return answer.copy(known = known)
            }
        },
    ) { clock() }

    /** The live location share this phone runs (ADR 0009). */
    val live = LiveSharing(
        scope, http, LivePrefs(context), location.fixes,
        firstFix = {
            if (!location.hasPermission || !location.isEnabled) null
            else location.fixes.replayCache.lastOrNull()?.takeIf { it.ageMs() <= 30_000 }
                ?: withTimeoutOrNull(15_000) { location.fixes.first() }
        },
        locationOk = { location.hasPermission && location.isEnabled },
        serverUrl = { settings.serverUrl },
        fixTimeMs = { System.currentTimeMillis() - it.ageMs() },
    )

    /** Updates of the APK from GitHub (builds with `-Powm.updater=true` only). */
    val updates = org.openwebmap.app.update.AppUpdater(context, settings, scope)

    /** The timeline (off until switched on): recording, its store (docs/research/2026-12-timeline.md). */
    val timeline = org.openwebmap.app.timeline.TimelineController(context, settings)

    /**
     * The blue dot and timeline may look up an address automatically only on the phone. Search
     * suggestions use it too while the server's answer is on its way.
     */
    val phoneGeocoder by lazy {
        val phoneSearch = SearchHttp(
            org.openwebmap.app.core.timeline.PhoneOnly,
            engine = OfflineGeocoder(offlineSearch).let { g -> SearchEngine(g::answer) },
            hasIndex = offlineSearch::hasIndex,
            offlineFirst = { true },
            phoneContext = SearchHttp.spareThread,
        )
        Geocoder(phoneSearch, { true }, org.openwebmap.app.core.timeline.PhoneOnly, strings::nearStreet) { strings.language }
    }

    /** The reminder of a parking time's end. */
    val parkingReminder by lazy { ParkingReminder(context) }

    val visitNames: org.openwebmap.app.core.timeline.VisitNames by lazy {
        org.openwebmap.app.core.timeline.VisitNames({ places.places.value.saved }, { timeline.positions.names() }, { strings.language }, phoneGeocoder::reverse)
    }

    init {
        // a share that ran before the app was closed goes on (or is stopped, if that was asked)
        live.resume()
        // while it runs, the service keeps the positions coming with the app in the background
        scope.launch { live.state.map { it?.running == true }.distinctUntilChanged().collect(navigation::setLiveSharing) }
        // the parked car's reminder follows every change of it (and is set again at the app's
        // start: a forced stop takes its alarm away); without an end there is none to look after
        scope.launch {
            settings.prefs.map { it.parked }.distinctUntilChanged().dropWhile { it?.untilMs == null }
                .collect { parkingReminder.sync(it, clock()) }
        }
        // another server set: whose begun downloads are whose changes
        scope.launch { settings.prefs.map { it.serverUrl }.distinctUntilChanged().drop(1).collect { offline.refreshBegun() } }
        scope.launch {
            combine(settings.prefs, connectivity.unmeteredWifi) { prefs, wifi -> prefs.regionWifiOnly to wifi }
                .distinctUntilChanged().collect { offline.checkDownloadNetwork() }
        }
        // a region's download goes on with the app in the background: the service keeps the
        // process running (begun by a tap on the screen, from where Android allows the start)
        scope.launch {
            offline.download.map { it?.showsNotification == true }.distinctUntilChanged().collect { running ->
                if (running) org.openwebmap.app.offline.OfflineDownloadService.start(context)
            }
        }
        scope.launch {
            combine(settings.prefs, offline.installed) { prefs, regions ->
                prefs.autoUpdateRegions && !prefs.offline && regions.isNotEmpty()
            }.distinctUntilChanged().collect { enabled ->
                org.openwebmap.app.offline.RegionUpdateJob.schedule(context, enabled)
            }
        }
        // a trip by car starts, or the connection comes back during one: the area around its
        // route, if no region or area on the phone holds it (not for a simulated drive, nor
        // in offline mode: the user wants nothing from the server then)
        scope.launch {
            navigationSession.state.map { s ->
                // (the destination: a stop reached drops out of the waypoints, the trip goes on)
                s?.takeIf { !it.simulated && it.route.mode == TravelMode.CAR }?.waypoints?.lastOrNull()?.lngLat
            }.distinctUntilChanged().collectLatest { trip ->
                routeAreas.tripEnded()
                if (trip == null) return@collectLatest
                // the route as the trip began: a reroute starts where the car is, and would make
                // another (smaller) area of it
                val shape = navigationSession.state.value?.route?.shape ?: return@collectLatest
                combine(connectivity.online, settings.prefs.map { it.offline }) { online, offlineMode -> online && !offlineMode }
                    .distinctUntilChanged()
                    .collectLatest { can ->
                        // a server that didn't answer, a download cut off in a dead zone Android
                        // counts as connected: again in a minute
                        while (can) {
                            if (!routeAreas.prepare(shape, offline.installed.value)) break
                            delay(AREA_RETRY_MS)
                        }
                    }
            }
        }
        // offline mode switched, the connection gone: navigation's traffic goes with it at once
        scope.launch {
            combine(settings.prefs.map { it.offline }.distinctUntilChanged(), connectivity.online) { _, _ -> }.collect {
                navigationSession.onTrafficKnownChanged()
            }
        }
        // offline, or a region arriving while offline: its search index opened now (reading its
        // records takes a second), not on the first keystroke
        scope.launch {
            combine(settings.prefs.map { it.offline }.distinctUntilChanged(), connectivity.online, offline.installed) { _, _, _ -> offlineActive }
                .collect { active ->
                    if (active) withContext(Dispatchers.IO) { runCatching { offlineSearch.warmUp() } }
                }
        }
    }
}

class OwmApp : Application() {
    /** Replaceable before first use: instrumented tests put a container with canned answers here. */
    var containerOverride: AppContainer? = null
    private val default by lazy { AppContainer(this) }
    val container: AppContainer get() = containerOverride ?: default
}
