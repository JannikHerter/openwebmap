package org.openwebmap.app.ui

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.graphics.RectF
import android.view.inputmethod.InputMethodManager
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.referentialEqualityPolicy
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.rememberCoroutineScope
import org.openwebmap.app.core.outing.outingLegs
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.view.SoftwareKeyboardControllerCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.ui.unit.Dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.CreditLine
import org.openwebmap.app.core.api.gapsAhead
import org.openwebmap.app.core.api.missedStops
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.nav.TripQuestion
import org.openwebmap.app.core.nav.TurnGuide
import org.openwebmap.app.core.api.StreetArea
import org.openwebmap.app.core.api.streetArea
import org.openwebmap.app.core.api.radarAroundUrl
import org.openwebmap.app.core.api.radarImageUrl
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.servedRegion
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.bboxOf
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.MAX_SAVED
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.RouteKind
import org.openwebmap.app.core.model.RouteNetwork
import org.openwebmap.app.core.model.WaymarkedRoute
import org.openwebmap.app.core.model.placesShown
import org.openwebmap.app.core.model.radarState
import org.openwebmap.app.core.model.shownLevel
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.PARKED_ID
import org.openwebmap.app.core.outing.HikesRoute
import org.openwebmap.app.data.BaseLayer
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.map.STREET_LEGEND
import org.openwebmap.app.map.INDOOR_MIN_ZOOM
import org.openwebmap.app.core.model.IndoorFeature
import kotlinx.coroutines.flow.emptyFlow
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.MapStyleKind
import org.openwebmap.app.map.MapTap
import org.openwebmap.app.map.MePuck
import org.openwebmap.app.map.navigationPuck
import org.openwebmap.app.location.declinationAt
import org.openwebmap.app.map.RadarImage
import org.openwebmap.app.map.MissedTurn
import org.openwebmap.app.map.rideTimeMs
import org.openwebmap.app.map.rideView
import org.openwebmap.app.map.Sketch
import org.openwebmap.app.map.WaypointHit

/** Panels that take the whole window on a phone (a list or a form needs the room). */
private val FULL_SCREEN = setOf(Panel.SEARCH, Panel.SAVED, Panel.SETTINGS, Panel.STEPS, Panel.TRAFFIC, Panel.LICENCES)

/** Whom the credit line has named already: turning the phone doesn't bring it back. */
private val CreditLineSaver = Saver<CreditLine, ArrayList<String>>(save = { ArrayList(it.named) }, restore = { CreditLine(it.toSet()) })

/**
 * The keyboard can reopen after search has gone, including when guidance changes
 * the window's lock-screen visibility. Dismiss it directly on the focused window.
 * An in-flight show can win over the first hide, so check the real insets again
 * during that transition. Leaving the preview or opening an editor cancels this.
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
internal fun DismissSearchKeyboard() {
    if (!LocalWindowInfo.current.isWindowFocused) return
    val view = LocalView.current
    val keyboard = WindowInsets.ime
    val density = LocalDensity.current
    val covered by remember(keyboard, density) { derivedStateOf { keyboard.getBottom(density) > 0 } }
    if (!WindowInsets.isImeVisible && !covered) return
    LaunchedEffect(view) {
        val ime = WindowInsetsCompat.Type.ime()
        val input = view.context.getSystemService(InputMethodManager::class.java) ?: return@LaunchedEffect
        repeat(4) { attempt ->
            if (attempt > 0) {
                delay(150L * attempt)
                val insets = ViewCompat.getRootWindowInsets(view) ?: return@LaunchedEffect
                if (!insets.isVisible(ime) && insets.getInsets(ime).bottom == 0) return@LaunchedEffect
            }
            if (!view.hasWindowFocus()) return@LaunchedEffect
            if (!input.hideSoftInputFromWindow(view.windowToken, 0)) SoftwareKeyboardControllerCompat(view).hide()
        }
    }
}

/**
 * The whole app: the map behind everything, and the panel placed for the window (a sheet on
 * phones, a side panel on tablets and unfolded foldables, below the fold on a half-opened one).
 */
@Composable
fun OwmScreen(vm: AppViewModel, fold: Fold?, requestLocation: () -> Unit) {
    val state by vm.ui.collectAsStateWithLifecycle()
    // beside a small card (TripCard) the panel and everything about it are still the trip's
    val ui by remember { derivedStateOf(referentialEqualityPolicy()) { state.besideCard } }
    val prefs by vm.screenPrefs.collectAsStateWithLifecycle()
    // Keep individual GPS fixes within the navigation banner, route progress and puck.
    val nav = vm.nav.collectAsStateWithLifecycle()
    val navigating by remember(nav) { derivedStateOf { nav.value != null } }
    val saved by vm.places.collectAsStateWithLifecycle()
    val radar by vm.radar.collectAsStateWithLifecycle()
    // lifecycle-aware: the device is not asked for its position while the app is hidden
    val fix = vm.fixes.collectAsStateWithLifecycle(initialValue = null)
    val shownFix = vm.shownFixes.collectAsStateWithLifecycle(initialValue = null)
    val flow by vm.flow.collectAsStateWithLifecycle()
    val events by vm.events.collectAsStateWithLifecycle()
    val imagery by vm.imageryNote.collectAsStateWithLifecycle()
    val wifi by vm.unmeteredWifi.collectAsStateWithLifecycle()

    var controller by remember { mutableStateOf<MapController?>(null) }
    var bearing by remember { mutableStateOf(0.0) }
    var tilted by remember { mutableStateOf(false) }
    // Each trip starts tilted, or flat with north at the top. Keep the driver's choice across fixes and reroutes.
    var nav3d by rememberSaveable(navigating) { mutableStateOf(!prefs.navigationNorthUp) }
    val canExplore = !ui.offline && !navigating && prefs.serverUrl.isNotEmpty()
    var exploring by remember(navigating, prefs.serverUrl, ui.panel) { mutableStateOf(false) }
    var terrainFailed by remember { mutableStateOf(false) }
    var zoom by remember { mutableStateOf(0.0) }
    var photoArea by remember { mutableStateOf<StreetArea?>(null) }
    var view by remember { mutableStateOf<BBox?>(null) }
    // Explain a gap once, even when panning around outside the downloaded regions.
    val missingRegion = ui.offline && !ui.offlineCovered
    var coverageHintDone by rememberSaveable(missingRegion) { mutableStateOf(false) }
    // The photos' credit stands on the map for a moment when a new publisher comes into view, then
    // only behind the ⓘ button (it covered much of a phone's map).
    var creditLine by rememberSaveable(prefs.baseLayer, stateSaver = CreditLineSaver) { mutableStateOf(CreditLine()) }
    // the hiking and cycling routes under a tap (web: RoutePopups.tsx)
    var tappedRoutes by remember { mutableStateOf<MapTap.Routes?>(null) }
    tappedRoutes?.let { tap ->
        RoutesDialog(
            tap.routes,
            onStages = { r -> r.id?.let { id -> vm.showHikes(HikesRoute(id, r.name, tap.at)) } },
        ) { tappedRoutes = null }
    }
    val air by vm.air.collectAsStateWithLifecycle()
    val warnings by vm.warnings.ui.collectAsStateWithLifecycle()
    val warningsLegend = { view: BBox?, center: LngLat ->
        warningsCard(warnings, view, center, vm.strings.language, vm.warnings::pick, vm.warnings::retry)
    }.takeIf { prefs.layers.warnings }
    val forecast by vm.forecast.ui.collectAsStateWithLifecycle()
    val forecastLegend = { view: BBox?, center: LngLat -> forecastCard(forecast, view, center, vm.forecast) }.takeIf { prefs.layers.forecast != null }
    var tappedAir by remember { mutableStateOf<org.openwebmap.app.core.api.AirStation?>(null) }
    LaunchedEffect(air.atMs) {
        if (tappedAir?.monitorId != null) tappedAir = air.stations?.firstOrNull { it.id == tappedAir?.id }
    }
    tappedAir?.let { AirStationDialog(it) { tappedAir = null } }
    var snapshot by remember { mutableStateOf<org.openwebmap.app.core.model.Place?>(null) }
    snapshot?.let { pin ->
        LocationDialog(vm, pin, prefs.serverUrl, !ui.offline && ui.liveView == null) { snapshot = null }
    }
    // the indoor maps' levels in view, and the one picked (web: IndoorLevels)
    var indoorLevels by remember { mutableStateOf(emptyList<String>()) }
    // (the same list until its rooms change: compared by reference, not polygon by polygon)
    var indoorRooms by remember { mutableStateOf(emptyList<IndoorFeature>(), referentialEqualityPolicy()) }
    var chosenLevel by rememberSaveable { mutableStateOf("0") }
    val dark = isDark(prefs.theme)
    val density = LocalDensity.current
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val resources = LocalResources.current

    val steps = ui.route?.takeIf { ui.panel == Panel.STEPS && !navigating }?.let {
        remember(IdentityKey(it.shape), IdentityKey(it.maneuvers)) { StepsState(it) }
    }
    if (steps != null) LoadLaterDepartures(vm, steps, ui, prefs)
    val turn = steps?.point
    val previewing by rememberUpdatedState(turn != null)
    BackHandler(enabled = navigating || ui.stack.size > 1) {
        when {
            navigating && ui.navEvent != null -> vm.closeNavEvent()
            navigating -> vm.stopNavigation()
            turn != null -> steps.index = null
            else -> vm.back()
        }
    }

    LaunchedEffect(Unit) { vm.locationRequests.collect { requestLocation() } }
    LaunchedEffect(Unit) {
        vm.removals.collect { removal ->
            // a newer removal replaces the snackbar of the one before
            snackbar.currentSnackbarData?.dismiss()
            launch {
                val answer = snackbar.showSnackbar(
                    resources.getString(removal.text, *removal.args.toTypedArray()),
                    actionLabel = resources.getString(R.string.undo),
                    duration = SnackbarDuration.Long,
                )
                if (answer == SnackbarResult.ActionPerformed) vm.undo(removal)
            }
        }
    }
    LaunchedEffect(Unit) {
        vm.notices.collect { notice ->
            if (notice == Notice.LOCATION_REFUSED) {
                val answer = snackbar.showSnackbar(
                    resources.getString(R.string.locationRefused),
                    actionLabel = resources.getString(R.string.openAppSettings),
                    duration = SnackbarDuration.Long,
                )
                if (answer == SnackbarResult.ActionPerformed) {
                    runCatching {
                        context.startActivity(
                            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)),
                        )
                    }
                }
                return@collect
            }
            snackbar.showSnackbar(
                resources.getString(
                    when (notice) {
                        Notice.NO_LOCATION -> R.string.locationUnavailable
                        Notice.LOCATION_OFF -> R.string.locationOff
                        Notice.LOCATION_REFUSED -> R.string.locationRefused
                        Notice.SERVER_SAVED -> R.string.serverSaved
                        Notice.TRIP_RUNNING -> R.string.tripRunning
                        Notice.LOCAL_NETWORK_REFUSED -> R.string.localNetworkRefused
                        Notice.TRANSFER_NONE -> R.string.transferNone
                        Notice.LOOKUP_FAILED -> R.string.timelineLookUpFailed
                        Notice.LOOKUP_NOTHING -> R.string.timelineLookUpNothing
                        Notice.PLACE_NOT_FOUND -> R.string.placeNotFound
                        Notice.UNSUPPORTED_LINK -> R.string.unsupportedLink
                        Notice.SAVED_FULL -> R.string.savedFull
                        Notice.SAVED_NOT_STORED -> R.string.savedNotStored
                    },
                    // (only `savedFull` has a place for it)
                    MAX_SAVED.toString(),
                ),
                duration = if (notice == Notice.SAVED_FULL || notice == Notice.SAVED_NOT_STORED) SnackbarDuration.Long
                else SnackbarDuration.Short,
            )
        }
    }

    val mapReady = { ready: MapController -> controller = ready }
    val mapEvents = remember(vm) {
        object : MapEvents {
            override fun onReady(controller: MapController) {
                val start = vm.prefs.value.camera
                if (start != null) controller.jumpTo(LngLat(start.first, start.second), start.third)
                else controller.fit(servedRegion.value.bounds, 0, animate = false)
                mapReady(controller)
            }

            override fun onTap(tap: MapTap, at: LngLat) {
                if (previewing || vm.ui.value.panel == Panel.OFFLINE_AREA) return
                // measuring: every tap is a point, also on a label or a marker (web: MapInteractions)
                if (vm.ui.value.measure != null) return vm.measureAdd(at)
                // navigating: a tap anywhere else on the map (a place, a label too) closes a closure's card
                if (navigating && tap !is MapTap.Event) vm.closeNavEvent()
                // "Add a missing place": a tap puts its pin there, also on a label (web: MapInteractions)
                if (vm.ui.value.panel == Panel.ADD_PLACE) return vm.moveAddPlace(at)
                // "Move" on the parked car's card: the car goes there, also onto a label
                if (!navigating && vm.ui.value.movesCar) return vm.moveParked(at)
                when (tap) {
                    MapTap.MyLocation -> if (!navigating) snapshot = vm.locationSnapshot()
                    is MapTap.Event -> vm.openEvent(tap.id)
                    // not while the routes are being replaced (their cards can't be chosen either)
                    is MapTap.AlternativeRoute -> if (!keepsRoutesShown(ui.routeLoad, ui.routes.size, prefs.transit)) vm.selectRoute(tap.index)
                    is MapTap.Poi -> vm.onPoiTapped(tap.name, tap.at, tap.kind, tap.overture)
                    is MapTap.Marker -> {
                        if (tap.placeId == PARKED_ID) return vm.showParkedCar(moveMap = false)
                        val u = vm.ui.value
                        // a shared list's dot: the user's own saved place, if it is saved
                        val shared = vm.sharedList.value?.list?.places.orEmpty().takeIf { Panel.SHARED_LIST in u.stack }.orEmpty().map { it.place }
                        (u.categoryPlaces + u.along?.places.orEmpty().map { it.place }).firstOrNull { it.id == tap.placeId }?.let { vm.showPlace(it, moveMap = false) }
                            ?: shared.firstOrNull { it.id == tap.placeId }?.let { vm.showPlace(vm.ownOr(it), moveMap = false) }
                    }
                    is MapTap.Saved -> vm.onSavedTapped(tap.placeId)
                    is MapTap.Label -> vm.onLabelTapped(tap.name, tap.at)
                    // not while navigating (web: RoutePopups, AirQualityLayer)
                    is MapTap.Routes -> if (!navigating) tappedRoutes = tap
                    is MapTap.Air -> if (!navigating) tappedAir = vm.air.value.stations?.firstOrNull { it.id == tap.stationId }
                    MapTap.StreetPhoto -> {
                        vm.foldLegend(STREET_LEGEND, true)
                        vm.openStreetPhotos(at)
                    }
                    is MapTap.Viewpoint -> {
                        vm.foldLegend(STREET_LEGEND, true)
                        vm.openViewpoint(tap.picture, tap.server)
                    }
                    MapTap.Nothing -> vm.onMapTapped(at)
                }
            }

            override fun onLongPress(at: LngLat) {
                if (!previewing && vm.ui.value.panel != Panel.OFFLINE_AREA) vm.onMapLongPress(at)
            }
            override fun canDragWaypoints() = vm.canDragWaypoints()
            override fun onWaypointDropped(hit: WaypointHit, at: LngLat) = vm.moveWaypoint(hit.id, hit.role, at)
            override fun onMovedByUser() = vm.onMapMovedByUser()
            override fun onIdle(controller: MapController) {
                val camera = controller.map.cameraPosition
                bearing = camera.bearing
                tilted = controller.tilted
                zoom = camera.zoom
                view = controller.visibleBounds
                photoArea = streetArea(controller.center, camera.zoom)
                vm.onViewChanged(controller.center, camera.zoom, controller.visibleBounds, camera.tilt > 0)
            }
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize().testTag("root")) {
        val picking = ui.panel == Panel.OFFLINE_AREA && !navigating
        val layout = chooseLayout(maxWidth.value, maxHeight.value, fold, navigating = navigating || picking)
        LaunchedEffect(layout is PaneLayout.Side) { vm.setSidePanel(layout is PaneLayout.Side) }
        val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
        val windowHeight = maxHeight
        val windowWidth = maxWidth
        val windowWidthPx = constraints.maxWidth
        val windowHeightPx = constraints.maxHeight
        var sheetHeightPx by remember { mutableIntStateOf(0) }
        var topBarHeightPx by remember { mutableIntStateOf(0) }
        var cardBounds by remember { mutableStateOf<Rect?>(null) }
        var navTopPx by remember { mutableIntStateOf(0) }
        var navBottomPx by remember { mutableIntStateOf(0) }
        val insets = WindowInsets.safeDrawing.asPaddingValues()
        val fullScreen = layout == PaneLayout.Sheet && ui.panel in FULL_SCREEN && !previewing
        // A full-screen panel handles the keyboard in its own layout. The map keeps its
        // padding underneath, so don't recompose this whole screen on every keyboard frame.
        val keepMapPadding = fullScreen && !navigating
        val insetTopPx = if (keepMapPadding) 0 else with(density) { insets.calculateTopPadding().roundToPx() }
        val insetBottomPx = if (keepMapPadding) 0 else with(density) { insets.calculateBottomPadding().roundToPx() }

        MapSurface(mapEvents, Modifier.fillMaxSize(), followingDrive = navigating && ui.navCamera == NavCamera.FOLLOW)
        if (steps != null && turn != null) {
            val map = controller
            DisposableEffect(map, steps) {
                val restore = map?.saveView()
                onDispose {
                    vm.setSketch("turn", emptyList())
                    restore?.invoke()
                }
            }
            LaunchedEffect(map, steps, steps.index) {
                val i = steps.step?.beginShapeIndex ?: return@LaunchedEffect
                val shape = steps.route.shape
                // Look along the approach so the bend on the map agrees with the arrow.
                val bearing = when {
                    i > 0 -> bearingDeg(shape[i - 1], turn)
                    shape.size > 1 -> bearingDeg(turn, shape[1])
                    else -> 0.0
                }
                vm.setSketch("turn", listOf(Sketch.Dot(turn, "turn")))
                map?.follow(turn, bearing, zoom = 17.5, tilt = 0.0, durationMs = 0)
            }
        }
        // the way the phone points, only while the dot is on the screen: the sensor is off while
        // driving or cycling (the route's direction instead), and while a panel or the street
        // photos cover the map
        val mapCovered = ui.street != null || fullScreen
        // (a simulated walk has a position without the device's)
        val dotShown by remember(nav, fix) {
            derivedStateOf {
                val trip = nav.value
                if (trip == null) fix.value != null else trip.route.mode == TravelMode.WALK && trip.position != null
            }
        }
        val wantHeading = dotShown && !mapCovered
        val headings = remember(wantHeading) { if (wantHeading) vm.headings else emptyFlow<Double?>() }
        // The compass and the moving dot are read only inside PositionEffects.
        val heading = headings.collectAsStateWithLifecycle(initialValue = null)

        val sketch by vm.sketch.collectAsStateWithLifecycle()
        val sharedList by vm.sharedList.collectAsStateWithLifecycle()
        val mapPrefs = if (picking) prefs.copy(baseLayer = BaseLayer.MAP, showTraffic = false, radar = false, layers = org.openwebmap.app.core.model.MapLayers()) else prefs
        // what the server has data for: asked once the map has its style, so as not to load that twice
        LaunchedEffect(controller, prefs.serverUrl, ui.offline) {
            controller?.firstStyle?.await() ?: return@LaunchedEffect
            if (!ui.offline) vm.refreshRegion()
        }
        val ground = canExplore && !exploring && !picking && wifi != null && tilted &&
            zoom >= org.openwebmap.app.core.api.GROUND_FROM && prefs.baseLayer == BaseLayer.MAP
        LaunchedEffect(controller, ground) {
            controller?.setGroundColours(ground)
            vm.setGroundColours(ground)
        }
        MapEffects(controller, vm, state, mapPrefs, nav, nav3d, shownFix, heading, flow, events, dark, vm.strings.language, radar, air, sketch, sharedList?.list, saved)
        // (a route has its own warnings, and the road should stay clear)
        WarningsOnMap(controller, vm.warnings, mapPrefs.layers.warnings && !ui.offline && !navigating, prefs.serverUrl, vm.strings.language)
        ForecastOnMap(controller, vm.forecast, mapPrefs.layers.forecast.takeIf { !ui.offline && !navigating }, prefs.serverUrl)
        val streetServer = prefs.serverUrl.takeIf { mapPrefs.layers.streetPhotos && !ui.offline && it.isNotEmpty() }
        val streetView = photoArea.takeIf { streetServer != null && !navigating && ui.liveView == null }
        LaunchedEffect(controller, streetServer, streetView) {
            val c = controller ?: return@LaunchedEffect
            c.setStreetPhotos(streetServer)
            if (streetServer == null) return@LaunchedEffect
            if (streetView == null) return@LaunchedEffect c.setViewpoints(emptyList())
            // A failed search says nothing about coverage. Keep the previous dots and
            // retry once when the server's one-minute failure cache has expired.
            val pictures = vm.streetViewpoints(streetView, streetServer) ?: run {
                delay(60_000)
                vm.streetViewpoints(streetView, streetServer)
            }
            if (pictures != null) c.setViewpoints(pictures)
        }
        // the map no panel covers: the floors in view are those drawn there (web: freeBoxes)
        val freeMap = freeMap(layout, windowWidthPx, windowHeightPx, density.density, rtl, navigating, ui.panel, sheetHeightPx, topBarHeightPx, navTopPx, navBottomPx)
        if (!navigating && !mapCovered && ui.panel == Panel.DIRECTIONS && !prefs.transit && ui.routes.size > 1 && ui.measure == null) {
            controller?.let { c ->
                val area = RectF(freeMap)
                area.top = maxOf(area.top, insetTopPx.toFloat())
                area.bottom = minOf(area.bottom, windowHeightPx - insetBottomPx.toFloat())
                // Leave the same column for the map controls as the camera padding below.
                if (rtl) area.left += 64 * density.density else area.right -= 64 * density.density
                RouteTimeLabels(c.map, ui, area, vm.strings, vm::selectRoute)
            }
        }
        // A tap, Add point or Undo changes the committed line. Aim again on the next gesture.
        val measureTarget = remember(controller, ui.panel, ui.measure, windowWidthPx, windowHeightPx) { mutableStateOf<LngLat?>(null) }
        if (ui.panel == Panel.MEASURE && !navigating) {
            controller?.let { map -> ui.measure?.let { MeasureOverlay(map, it.last(), measureTarget) } }
        }
        // Independent of the button column: a place sheet can leave room only for the scale.
        // Keep clear of the browsing buttons and, in navigation, the speed and recenter controls.
        val scaleBottom = maxOf(windowHeightPx - freeMap.bottom, insetBottomPx.toFloat())
        val scaleRoom = windowHeightPx - scaleBottom - maxOf(freeMap.top, insetTopPx.toFloat())
        if (!mapCovered && scaleRoom >= with(density) { 72.dp.toPx() }) {
            controller?.let { map ->
                val corner = if (layout is PaneLayout.Side) {
                    val compact = layout.compactNavigation
                    Modifier.align(if (compact) Alignment.BottomStart else Alignment.TopStart)
                        .padding(start = layout.mapStartDp.dp, bottom = if (compact) 56.dp else 0.dp)
                        .windowInsetsPadding(WindowInsets.safeDrawing)
                } else {
                    val tabletopTrip = navigating && layout is PaneLayout.Tabletop
                    Modifier.align(if (tabletopTrip) Alignment.BottomCenter else Alignment.BottomStart)
                        .padding(bottom = with(density) { scaleBottom.toDp() })
                        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
                }
                MapScaleBar(map, prefs.alwaysShowScale, corner.padding(12.dp))
            }
        }
        // the levels come with the tiles, which go on loading after the map stopped moving (and
        // anew at once when a panel changes what is free)
        LaunchedEffect(controller, prefs.layers.indoor, zoom >= INDOOR_MIN_ZOOM, freeMap) {
            val c = controller ?: return@LaunchedEffect
            if (!prefs.layers.indoor || zoom < INDOOR_MIN_ZOOM) {
                indoorLevels = emptyList()
                indoorRooms = emptyList()
                c.forgetIndoorRooms()
                return@LaunchedEffect
            }
            while (true) {
                indoorLevels = c.indoorLevels(freeMap)
                indoorRooms = c.indoorRooms()
                delay(1_500)
            }
        }
        // a floor asked for from a card ("At this place")
        LaunchedEffect(vm) { vm.indoorLevelRequests.collect { chosenLevel = it } }
        val shownLevel = shownLevel(indoorLevels, chosenLevel)
        // the picker is up: several floors in view (one alone is drawn, nothing else changes),
        // not while navigating (no map buttons, so no picker)
        val pickingLevel = prefs.layers.indoor && indoorLevels.size >= 2 && shownLevel != null && !navigating
        LaunchedEffect(controller, shownLevel, pickingLevel, indoorRooms) { controller?.setIndoorLevel(shownLevel, pickingLevel, indoorRooms) }
        CameraCommands(vm, controller)

        // the part of the map the panels leave free: the camera keeps its target in it
        LaunchedEffect(
            controller, layout, windowWidthPx, windowHeightPx, density.density, rtl,
            sheetHeightPx, topBarHeightPx, navTopPx, navBottomPx, navigating, prefs.navigationNorthUp, ui.panel, fullScreen, insetTopPx, insetBottomPx,
        ) {
            val c = controller ?: return@LaunchedEffect
            if (picking) return@LaunchedEffect // the picker fits the selection in its own viewport
            val dp = density.density
            var left = 0
            var top = insetTopPx
            var right = 0
            var bottom = insetBottomPx
            // Only bias the position down when the road ahead is always at the top.
            val lookAhead = if (prefs.navigationNorthUp) 0.0 else 0.3
            when (layout) {
                PaneLayout.Sheet -> {
                    if (navigating) {
                        top = navTopPx + ((windowHeightPx - navTopPx - navBottomPx) * lookAhead).roundToInt()
                        bottom = navBottomPx
                    } else if (ui.panel == Panel.HOME) {
                        top = maxOf(insetTopPx, topBarHeightPx)
                    } else if (fullScreen) {
                        // the map is hidden: keep its padding for when it shows again
                        return@LaunchedEffect
                    } else {
                        bottom = maxOf(insetBottomPx, sheetHeightPx)
                        if (ui.panel == Panel.PLACE) top = maxOf(insetTopPx, topBarHeightPx)
                    }
                }
                is PaneLayout.Side -> {
                    val start = (layout.mapStartDp * dp).roundToInt()
                    if (rtl) right = start else left = start
                    if (navigating) top = insetTopPx + ((windowHeightPx - insetTopPx - insetBottomPx) * lookAhead).roundToInt()
                }
                is PaneLayout.Tabletop -> {
                    bottom = windowHeightPx - (layout.mapBottomDp * dp).roundToInt()
                    if (navigating) top = navTopPx
                }
            }
            // the column of map buttons at the side (12 dp from the edge, 48 dp wide): what is
            // fitted (a route, a list's places) stays clear of it, as of the panels
            if (!navigating) {
                val buttons = (64 * dp).roundToInt()
                if (rtl) left += buttons else right += buttons
            }
            // never so much that nothing of the map is left to aim at: a sheet higher than that
            // (directions with stops at their middle stop) gives up the rest, the route still fitted
            // above it (skipped, the room of before stayed and the sheet covered the route's end)
            val most = (windowHeightPx * 0.8).roundToInt()
            if (top + bottom > most) bottom = (most - top).coerceAtLeast(0)
            if (left + right > windowWidthPx * 0.8) return@LaunchedEffect
            c.setPadding(left, top, right, bottom)
        }

        // a closure's card goes with the navigation it was opened in (also one Android Auto ended)
        LaunchedEffect(navigating) { if (!navigating) vm.closeNavEvent() }
        if (navigating) {
            DismissSearchKeyboard()
            TripOverlay(
                nav, vm, ui, layout, server = prefs.serverUrl,
                layersAndCredits = {
                    val following = ui.navCamera == NavCamera.FOLLOW && nav.value?.arrived == false
                    val raised = if (following) nav3d else tilted
                    NavigationMapButtons(
                        prefs, ui.offline, raised, imagery,
                        vm::setShowTraffic, vm::setBaseLayer, vm::setMapLayers,
                        on3d = {
                            nav3d = !raised
                            // While panned or after arrival, a resize mustn't replay the last follow.
                            if (!following) controller?.apply {
                                onUserMoved()
                                toggle3d()
                            }
                            // the tilted view is the user's own: a reroute must not flatten it again
                            if (ui.navCamera == NavCamera.OVERVIEW) vm.onMapMovedByUser()
                        },
                    )
                },
                onTopHeight = { navTopPx = it }, onBottomHeight = { navBottomPx = it },
            )
        } else if (picking) {
            OfflineAreaPicker(vm, ui, prefs.serverUrl, controller, layout)
        } else {
            val panel: @Composable () -> Unit = {
                // each panel comes in: fades in and rises a little (not all at once in a frame)
                val appear = remember(ui.panel) { Animatable(0f) }
                LaunchedEffect(ui.panel) { appear.animateTo(1f, tween(240, easing = FastOutSlowInEasing)) }
                Box(
                    Modifier.graphicsLayer {
                        alpha = appear.value
                        translationY = (1f - appear.value) * 16.dp.toPx()
                    },
                ) {
                    val needsDistance = ui.panel == Panel.SEARCH || ui.panel == Panel.PLACE || ui.panel == Panel.CATEGORY
                    PanelContent(vm, ui, prefs, saved, if (needsDistance) fix.value else null, layout, requestLocation, steps, measureTarget)
                }
            }
            // pinned under the panel's content (directions: the chosen route and "Start")
            val footer: (@Composable () -> Unit)? =
                if (hasDirectionsFooter(ui, prefs)) ({ DirectionsFooter(vm, ui, prefs) }) else null
            val home = layout == PaneLayout.Sheet && ui.panel == Panel.HOME
            val homeRoom = with(density) { (windowHeightPx - topBarHeightPx - insetBottomPx).toDp() }
            val buttons: @Composable (Modifier, Boolean) -> Unit = { modifier, covered ->
                // Give the user time to read it on the map after switching offline in Settings.
                val explainGap = missingRegion && !coverageHintDone && ui.panel != Panel.OFFLINE && ui.panel != Panel.SETTINGS
                if (explainGap) {
                    val accessibility = LocalAccessibilityManager.current
                    LaunchedEffect(Unit) {
                        delay(accessibility?.calculateRecommendedTimeoutMillis(5_000L, containsText = true) ?: 5_000L)
                        coverageHintDone = true
                    }
                }
                // (navigating and previewing a turn the credit is behind ⓘ only, and isn't counted as seen)
                val line = creditLine.inView(imagery)
                if (!previewing) SideEffect { creditLine = line }
                if (previewing) {
                    MapCreditsButton(prefs.baseLayer == BaseLayer.SATELLITE || imagery != null, modifier, prefs.radar, prefs.layers.air, prefs.layers.warnings, prefs.layers.forecast != null, imagery)
                } else MapButtons(
                    modifier = modifier,
                    covered = covered,
                    prefs = prefs,
                    bearing = bearing,
                    following = ui.following,
                    showZoom = layout != PaneLayout.Sheet,
                    availableHeight = when {
                        home -> homeRoom - 24.dp
                        layout is PaneLayout.Side -> windowHeight - insets.calculateTopPadding() - insets.calculateBottomPadding() - 32.dp
                        else -> null
                    },
                    narrow = windowWidth < 480.dp,
                    // the layers: a menu at the button beside a side panel, a sheet kept in the
                    // lower half in tabletop, a sheet from below on the phone
                    layersMaxHeight = when (layout) {
                        is PaneLayout.Side -> null
                        is PaneLayout.Tabletop -> windowHeight - layout.panelTopDp.dp
                        else -> Dp.Infinity
                    },
                    onLocate = { if (vm.hasLocationPermission) vm.locate() else requestLocation() },
                    onNorth = vm::resetNorth,
                    onZoom = vm::zoomBy,
                    onTraffic = vm::setShowTraffic,
                    onTrafficSources = vm::openTrafficSources,
                    onBaseLayer = vm::setBaseLayer,
                    onRadar = vm::setRadar,
                    onLayers = { layers ->
                        if (canExplore && tilted && layers.terrain && !prefs.layers.terrain) exploring = true
                        vm.setMapLayers(layers)
                    },
                    tilted = tilted,
                    exploring = exploring,
                    on3d = {
                        if (canExplore && prefs.layers.terrain && !tilted) exploring = true
                        else controller?.toggle3d()
                    },
                    indoorLevels = indoorLevels,
                    indoorLevel = shownLevel,
                    onIndoorLevel = { chosenLevel = it },
                    radarBar = { RadarBar(radar, radarState(radar.frames, radar.failed, view, zoom, vm.now()), vm::pickRadarFrame, vm::toggleRadarPlay, vm::retryRadar) },
                    // (offline these layers aren't drawn: no legends for them either)
                    legends = {
                        if (!ui.offline) MapLegends(controller, prefs, dark, air, view, zoom, ui.panel == Panel.HOME, vm::retryAir, listOfNotNull(warningsLegend, forecastLegend), vm::foldLegend)
                    },
                    imagery = imagery,
                    imageryCreditShown = line.shown,
                    onImageryCreditSeen = { creditLine = line.stood(imagery) },
                    offlineNote = when {
                        !ui.offline -> null
                        explainGap -> stringResource(R.string.offlineNoMapHere)
                        else -> stringResource(R.string.offlineBadge)
                    },
                    // offline by choice, with a connection: a tap goes back online; offline mode
                    // sits deep in the settings, so a stray tap can be taken back
                    onGoOnline = if (ui.canGoOnline) ({
                        vm.setOfflineMode(false)
                        snackbar.currentSnackbarData?.dismiss()
                        scope.launch {
                            val answer = snackbar.showSnackbar(
                                resources.getString(R.string.offlineModeOff),
                                actionLabel = resources.getString(R.string.undo),
                                duration = SnackbarDuration.Long,
                            )
                            if (answer == SnackbarResult.ActionPerformed) vm.setOfflineMode(true)
                        }
                    }) else null,
                )
            }
            when (layout) {
                PaneLayout.Sheet -> {
                    // the search bar slides away when a panel opens, and back with the map alone;
                    // on a place card it stays, to search and look for categories around it
                    AnimatedVisibility(
                        visible = ui.panel == Panel.HOME || ui.panel == Panel.PLACE,
                        modifier = Modifier.align(Alignment.TopCenter),
                        enter = fadeIn(tween(200)) + slideInVertically(tween(240)) { -it / 3 },
                        exit = fadeOut(tween(150)) + slideOutVertically(tween(200)) { -it / 3 },
                    ) {
                        // (the last place while it slides away: no flash of the home bar)
                        var near by remember { mutableStateOf(ui.place) }
                        if (ui.panel == Panel.PLACE) near = ui.place else if (ui.panel == Panel.HOME) near = null
                        // Even a download offer or live banner must leave one row of map buttons.
                        val bar = Modifier.onSizeChanged { topBarHeightPx = it.height }
                        val sizedBar = if (home) {
                            val limit = (windowHeight - insets.calculateBottomPadding() - 72.dp).coerceAtLeast(0.dp)
                            bar.heightIn(max = limit).verticalScroll(rememberScrollState())
                        } else bar
                        HomeTopBar(vm, saved, ui.offlineOffer, near, sizedBar)
                    }
                    val top = if (fullScreen || home) 0.dp else insets.calculateTopPadding()
                    Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(top = top)) {
                        if (home) {
                            buttons(
                                Modifier.align(Alignment.End)
                                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                                    .heightIn(max = homeRoom.coerceAtLeast(72.dp)).padding(12.dp),
                                false,
                            )
                        } else if (!fullScreen) {
                            // Measure the sheet first. Even invisible controls used to take 184 dp
                            // away from it, leaving the directions footer outside a short window.
                            // Keep their natural height to fade them out above a high sheet.
                            val reserve = if (ui.panel == Panel.PLACE) topBarHeightPx - insetTopPx else with(density) { 8.dp.roundToPx() }
                            var hidden by remember { mutableStateOf(false) }
                            val shown by animateFloatAsState(if (hidden) 0f else 1f, label = "mapButtons")
                            Box(
                                Modifier.align(Alignment.End).weight(1f, fill = false)
                                    .layout { measurable, bounds ->
                                        val child = measurable.measure(bounds.copy(maxHeight = Constraints.Infinity))
                                        val height = minOf(child.height, bounds.maxHeight)
                                        layout(child.width, height) {
                                            hidden = child.height + reserve > bounds.maxHeight
                                            // Once faded out, leave touches to the underlying map.
                                            if (shown > 0f) child.placeWithLayer(0, height - child.height) { alpha = shown }
                                        }
                                    }
                                    .then(if (hidden) Modifier.clearAndSetSemantics {}.consumeTouches() else Modifier),
                            ) { buttons(Modifier.padding(12.dp), hidden) }
                        }
                        if (ui.panel != Panel.HOME) {
                            if (fullScreen) {
                                Surface(Modifier.fillMaxSize().testTag("panel"), color = MaterialTheme.colorScheme.surface) {
                                    Box(Modifier.windowInsetsPadding(WindowInsets.safeDrawing)) { panel() }
                                }
                            } else {
                                BottomSheet(
                                    collapsed = ui.collapsed,
                                    onCollapsed = vm::setCollapsed,
                                    windowHeight = windowHeight,
                                    topInset = top,
                                    // car, bike, walk ↔ public transport: opened anew, at its height
                                    panelKey = ui.panel to (ui.panel == Panel.DIRECTIONS && prefs.transit),
                                    opensFull = ui.panel == Panel.DIRECTIONS && prefs.transit,
                                    // the map keeps clear what the sheet takes once it rests
                                    // (not each frame of a drag: the map would jump along)
                                    onRestingHeight = { sheetHeightPx = it },
                                    footer = footer,
                                    content = panel,
                                )
                            }
                        }
                    }
                }
                is PaneLayout.Side -> {
                    Surface(
                        Modifier.align(Alignment.CenterStart).width(layout.widthDp.dp).fillMaxHeight().testTag("panel"),
                        color = MaterialTheme.colorScheme.surface,
                        shadowElevation = 6.dp,
                    ) {
                        Column(Modifier.windowInsetsPadding(WindowInsets.safeDrawing)) {
                            Box(Modifier.weight(1f)) { panel() }
                            footer?.invoke()
                        }
                    }
                    val place = state.place
                    if (state.tripCard && place != null) {
                        TripCard(
                            vm, state, place, prefs,
                            // between the panel and the map buttons
                            Modifier.align(Alignment.BottomCenter).padding(start = layout.mapStartDp.dp)
                                .windowInsetsPadding(WindowInsets.safeDrawing).padding(start = 16.dp, end = 80.dp, bottom = 16.dp)
                                // the map stays where it is, unless the card would hide the place
                                .onGloballyPositioned { if (cardBounds != it.boundsInWindow()) cardBounds = it.boundsInWindow() },
                        )
                        LaunchedEffect(controller, place.lngLat, cardBounds) {
                            cardBounds?.let { controller?.uncover(place.lngLat, it.left, it.top, it.right, it.bottom) }
                        }
                    }
                    buttons(Modifier.align(Alignment.BottomEnd).padding(start = layout.mapStartDp.dp).windowInsetsPadding(WindowInsets.safeDrawing).padding(16.dp), false)
                }
                is PaneLayout.Tabletop -> {
                    Box(Modifier.fillMaxWidth().height(layout.mapBottomDp.dp)) {
                        buttons(Modifier.align(Alignment.BottomEnd).padding(12.dp), false)
                    }
                    Surface(
                        Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(windowHeight - layout.panelTopDp.dp).testTag("panel"),
                        color = MaterialTheme.colorScheme.surface,
                    ) {
                        Column(Modifier.windowInsetsPadding(WindowInsets.safeDrawing)) {
                            Box(Modifier.weight(1f)) { panel() }
                            footer?.invoke()
                        }
                    }
                }
            }
        }

        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).windowInsetsPadding(WindowInsets.safeDrawing))
        ImportOfferDialog(vm)
        ui.street?.let { StreetViewer(vm, it) }
        if (exploring && prefs.layers.terrain) controller?.let { map ->
            TerrainViewer(
                map, prefs, vm.strings.language, dark, vm::setBaseLayer, vm::onMapMovedByUser,
                onClose = { exploring = false },
                onFailure = {
                    exploring = false
                    terrainFailed = true
                    if (!map.tilted) map.toggle3d()
                },
            )
        }
        LaunchedEffect(terrainFailed) {
            if (terrainFailed) {
                snackbar.showSnackbar(resources.getString(R.string.terrainUnavailable))
                terrainFailed = false
            }
        }

        if (prefs.serverUrl.isEmpty() && !navigating && ui.panel != Panel.SETTINGS && !picking) {
            // over the map's part of the window (the map has nothing to show yet), which also
            // keeps it clear of a hinge
            val area = when (layout) {
                PaneLayout.Sheet -> Modifier.fillMaxSize()
                is PaneLayout.Side -> Modifier.fillMaxSize().padding(start = layout.mapStartDp.dp)
                is PaneLayout.Tabletop -> Modifier.fillMaxWidth().height(layout.mapBottomDp.dp)
            }
            Box(area, contentAlignment = Alignment.Center) { NoServerCard(Modifier, onOpenSettings = vm::openSettings) }
        }
        ContinueTripDialog(vm)
    }
}

/** One answer to hit without looking for it: this can be asked on the road. */
@Composable
private fun ContinueTripDialog(vm: AppViewModel) {
    val question by vm.tripQuestion.collectAsStateWithLifecycle()
    val asks by vm.asksAboutTrip.collectAsStateWithLifecycle()
    if (!asks) return
    val (trip, status) = question ?: return
    AlertDialog(
        // (a tap beside it is no answer)
        onDismissRequest = {},
        title = { Text(stringResource(R.string.tripInterrupted)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (status == TripQuestion.Status.FAILED) Text(stringResource(R.string.routeError), color = MaterialTheme.colorScheme.error)
                Button(
                    vm::continueTrip,
                    Modifier.fillMaxWidth().heightIn(min = 72.dp).testTag("continueTrip"),
                    enabled = status != TripQuestion.Status.ROUTING,
                ) {
                    Text(
                        when {
                            status == TripQuestion.Status.ROUTING -> stringResource(R.string.routeFromHere)
                            trip.destination.isMyLocation -> stringResource(R.string.continueToStart)
                            else -> stringResource(R.string.continueTo, trip.destination.name)
                        },
                        style = MaterialTheme.typography.titleMedium, maxLines = 3, overflow = TextOverflow.Ellipsis,
                    )
                }
                TextButton(vm::endKeptTrip, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("endKeptTrip")) { Text(stringResource(R.string.stopNavigation)) }
            }
        },
        confirmButton = {},
    )
}

@Composable
private fun BoxScope.TripOverlay(
    nav: State<NavState?>,
    vm: AppViewModel,
    ui: UiState,
    layout: PaneLayout,
    server: String,
    layersAndCredits: @Composable () -> Unit,
    onTopHeight: (Int) -> Unit,
    onBottomHeight: (Int) -> Unit,
) {
    val currentNav = nav.value ?: return
    val voiceUnavailable by vm.voiceUnavailable.collectAsStateWithLifecycle()
    // the area around the route, on mobile data: asked once, as the trip starts
    val areaOffer by vm.routeAreaOffer.collectAsStateWithLifecycle()
    if (!currentNav.arrived) areaOffer?.let { offer ->
        val size = android.text.format.Formatter.formatShortFileSize(LocalContext.current, offer.bytes)
        AlertDialog(
            onDismissRequest = vm::declineRouteArea,
            title = { Text(stringResource(R.string.routeAreaAsk)) },
            text = { Text(stringResource(R.string.routeAreaAskText, size)) },
            confirmButton = {
                TextButton(vm::acceptRouteArea, Modifier.testTag("routeAreaDownload")) { Text(stringResource(R.string.offlineDownload)) }
            },
            dismissButton = {
                TextButton(vm::declineRouteArea, Modifier.testTag("routeAreaNotNow")) { Text(stringResource(R.string.routeAreaNotNow)) }
            },
            modifier = Modifier.testTag("routeAreaOffer"),
        )
    }
    if (currentNav.arrived) ui.nextTrip?.let { trip ->
        AlertDialog(
            onDismissRequest = vm::dismissNextTrip,
            title = { Text(stringResource(R.string.openNextTrip)) },
            text = { Text(trip.stops.last()?.name.orEmpty(), maxLines = 3, overflow = TextOverflow.Ellipsis) },
            confirmButton = {
                TextButton({ vm.openNextTrip(trip) }) { Text(stringResource(R.string.endAndOpen)) }
            },
            dismissButton = {
                TextButton(vm::dismissNextTrip) { Text(stringResource(R.string.cancel)) }
            },
        )
    }
    var searching by remember(currentNav.route, currentNav.canSearchStops, server) { mutableStateOf(false) }
    if (searching && currentNav.canSearchStops) {
        DriveSearchDialog(vm, currentNav, server, onDismiss = { searching = false })
    }
    NavigationOverlay(
        state = currentNav,
        following = ui.navCamera == NavCamera.FOLLOW,
        voiceUnavailable = voiceUnavailable,
        layersAndCredits = layersAndCredits,
        layout = layout,
        strings = vm.strings,
        onToggleCamera = vm::toggleNavCamera,
        onVoiceMode = vm::setVoiceMode,
        onStop = vm::stopNavigation,
        onSearch = { searching = true },
        onTopHeight = onTopHeight,
        onBottomHeight = onBottomHeight,
        card = { modifier ->
            ui.navEvent?.let { event ->
                key(event.id) { NavEventCard(event, ui.navEventLoad, vm.strings, onClose = vm::closeNavEvent, modifier = modifier) }
            }
        },
        arrival = {
            // asked once per arrival: rating it mustn't make the question vanish before the thanks
            currentNav.destination?.let { dest ->
                key(dest.id) {
                    val ask = remember { vm.askAfterArrival(dest) }
                    if (ask) {
                        ArrivalRating(
                            dest.name,
                            onPublish = { stars -> vm.publishReview(dest, stars, "", "", visited = true) },
                            onTurnOff = vm::turnReviewPromptOff,
                        )
                    }
                }
            }
        },
    )
}

/** The part of the map no panel, search bar or navigation banner covers, in the map's pixels. */
private fun freeMap(
    layout: PaneLayout,
    width: Int,
    height: Int,
    density: Float,
    rtl: Boolean,
    navigating: Boolean,
    panel: Panel,
    sheetHeight: Int,
    topBarHeight: Int,
    navTop: Int,
    navBottom: Int,
): RectF = when (layout) {
    PaneLayout.Sheet -> when {
        navigating -> RectF(0f, navTop.toFloat(), width.toFloat(), (height - navBottom).toFloat())
        panel in FULL_SCREEN -> RectF()
        else -> {
            // the search bar over the map alone and over a place card, a sheet under any panel
            val top = if (panel == Panel.HOME || panel == Panel.PLACE) topBarHeight else 0
            val bottom = if (panel == Panel.HOME) 0 else sheetHeight
            RectF(0f, top.toFloat(), width.toFloat(), (height - bottom).toFloat())
        }
    }
    is PaneLayout.Side -> {
        val start = layout.mapStartDp * density
        if (rtl) RectF(0f, 0f, width - start, height.toFloat()) else RectF(start, 0f, width.toFloat(), height.toFloat())
    }
    is PaneLayout.Tabletop -> RectF(0f, if (navigating) navTop.toFloat() else 0f, width.toFloat(), layout.mapBottomDp * density)
}

/** Puts the app's state on the map: style, traffic, routes, markers, position, camera. */
@Composable
private fun MapEffects(
    controller: MapController?,
    vm: AppViewModel,
    ui: UiState,
    prefs: Prefs,
    nav: State<NavState?>,
    nav3d: Boolean,
    shownFix: State<Fix?>,
    // where the phone points (magnetic north)
    headingState: State<Double?>,
    flow: List<org.openwebmap.app.core.api.FlowSegment>,
    events: List<org.openwebmap.app.core.model.TrafficEvent>,
    dark: Boolean,
    language: String,
    radar: RadarUi,
    air: AirUi,
    sketch: Map<String, List<org.openwebmap.app.map.Sketch>>,
    // the shared list that was opened (web: SharedList.tsx's store)
    sharedList: org.openwebmap.app.core.text.SharedList?,
    saved: org.openwebmap.app.data.Places,
) {
    val c = controller ?: return
    val route by remember(nav) { derivedStateOf { nav.value?.route } }
    val destination by remember(nav) { derivedStateOf { nav.value?.destination } }
    val navigating = route != null
    val region by servedRegion.collectAsStateWithLifecycle()
    LaunchedEffect(c, dark, prefs.baseLayer, prefs.serverUrl, language, ui.offline, ui.offlineMap, prefs.layers, region) {
        val kind = when {
            // aerial photos come from the server: offline it is the map
            prefs.baseLayer == BaseLayer.SATELLITE && !ui.offline -> if (dark) MapStyleKind.SATELLITE_DARK else MapStyleKind.SATELLITE
            dark -> MapStyleKind.DARK
            else -> MapStyleKind.LIGHT
        }
        // (offline: only what the region's file has; relief and routes come from the server)
        c.setStyle(
            kind, prefs.serverUrl, language, ui.offlineMap,
            if (ui.offline) prefs.layers.copy(terrain = false, hiking = false, cycling = false, indoor = false, transit = false) else prefs.layers,
            offline = ui.offline,
        )
    }
    // contour lines from the server's terrain tiles (not offline: the regions carry no terrain)
    LaunchedEffect(c, prefs.layers.contours, prefs.serverUrl, ui.offline) {
        val on = prefs.layers.contours && !ui.offline && prefs.serverUrl.isNotEmpty()
        c.setContours(if (on) org.openwebmap.app.map.contourTilesUrl(prefs.serverUrl) else null)
    }
    // offline the traffic of before is not of now: not shown as if it were
    LaunchedEffect(c, flow, ui.offline) { c.setFlow(if (ui.offline) emptyList() else flow) }
    LaunchedEffect(c, events, ui.offline) { c.setEvents(if (ui.offline) emptyList() else events) }
    LaunchedEffect(c, prefs.showTraffic) { c.setTrafficVisible(prefs.showTraffic) }
    val hideRoutes = Panel.RENTALS in ui.stack
    LaunchedEffect(c, ui.routes, ui.selectedRoute, route, hideRoutes) {
        val active = route
        when {
            active != null -> c.setRoutes(listOf(active), 0)
            hideRoutes -> c.setRoutes(emptyList(), 0)
            else -> c.setRoutes(ui.routes, ui.selectedRoute)
        }
    }
    // from where the route ends to the place itself, where no way of the trip leads there
    val roundTripPoint = stringResource(R.string.roundTripPoint)
    val waypoints by remember(nav) { derivedStateOf { nav.value?.waypoints } }
    val rerouting by remember(nav) { derivedStateOf { nav.value.let { it != null && it.status != RouteStatus.READY } } }
    LaunchedEffect(c, ui.route, ui.routeLoad, ui.from, ui.via, ui.to, route, waypoints, rerouting, hideRoutes) {
        val active = route
        val planned = ui.route
        c.setRouteGaps(
            when {
                // the stops passed are gone from the trip already, but not from the route
                rerouting -> return@LaunchedEffect
                active != null -> gapsAhead(active, waypoints.orEmpty(), roundTripPoint)
                hideRoutes || planned == null -> emptyList()
                // the line still on the map belongs to the trip before the change
                keepsRoutesShown(ui.routeLoad, ui.routes.size, transit = false) -> return@LaunchedEffect
                else -> missedStops(planned, ui.stopsToReach(roundTripPoint)).map { it.line }
            },
        )
    }
    // public transport: the open connection, or the first of the list
    val transitLegs = when {
        navigating -> emptyList()
        // an Outing's ways there and back, drawn as the legs of a connection (web: OutingCard's lines)
        ui.outingPlan != null && !prefs.transit -> remember(ui.outingPlan) { ui.outingPlan?.let(::outingLegs).orEmpty() }
        else -> (ui.itinerary ?: ui.defaultTrip)?.legs.orEmpty()
    }
    LaunchedEffect(c, transitLegs) { c.setTransit(transitLegs) }
    val original = remember(ui.gpxPreview) {
        ui.gpxPreview.orEmpty().flatMap { track ->
            track.segments.filter { it.size >= 2 }.map { Sketch.Path(it, "gpx", width = 4f) }
        }
    }
    LaunchedEffect(c, sketch, original) { c.setSketch(sketch.values.flatten() + original) }
    // the air quality layer's stations (from the server: not offline)
    LaunchedEffect(c, air, prefs.layers.air, ui.offline) {
        c.setAirStations(if (prefs.layers.air && !ui.offline) air.stations.orEmpty() else null, air.atMs)
    }
    // the rain radar's frame (web: RadarLayer.tsx: an image over DWD's area, one around it)
    val radarFrame = radar.frame
    LaunchedEffect(c, radarFrame, radar.frames, prefs.serverUrl, prefs.radar) {
        val frames = radar.frames
        c.setRadar(
            if (!prefs.radar || radarFrame == null || frames == null) null
            else {
                val minZoom = frames.minZoom.toFloat()
                fun box(b: List<Double>) = BBox(b[0], b[1], b[2], b[3])
                val around = frames.around?.bounds?.takeIf { it.size == 4 }
                RadarImage(
                    radarImageUrl(prefs.serverUrl, radarFrame),
                    box(frames.bounds),
                    minZoom,
                    around?.let { RadarImage(radarAroundUrl(prefs.serverUrl, radarFrame), box(it), minZoom) },
                )
            },
        )
    }
    // the saved places, not while navigating: there only the way counts. An open list from any zoom
    val savedShown = remember(saved.saved, saved.hiddenLists, navigating) {
        if (navigating) emptyList() else placesShown(saved.saved, saved.hiddenLists)
    }
    val listOpen = Panel.SAVED_LIST in ui.stack && (ui.panel == Panel.SAVED_LIST || ui.panel == Panel.PLACE)
    LaunchedEffect(c, savedShown, listOpen) { c.setSaved(savedShown, anyZoom = listOpen) }
    val liveName = stringResource(R.string.liveLocation)
    // the parked car, unless a trip or its own card shows that spot (web: ParkedMarker)
    val parked = prefs.parked?.takeIf {
        !navigating && ui.panel !in ROUTE_PANELS && !ui.overTrip && ui.panel != Panel.ADD_PLACE && ui.panel != Panel.MEASURE && !(ui.panel == Panel.PLACE && ui.place?.id == PARKED_ID)
    }?.lngLat
    // the list's places that pass its filters, as the list shows them (web: CategoryPanel.tsx `visible`)
    // (the markers: which places, not their order, so `nearestFirst` and `categoryAt` aren't keys)
    val categoryShown = if (!navigating && (ui.panel == Panel.CATEGORY || (ui.panel == Panel.PLACE && ui.category != null))) {
        val base = ui.rememberCategoryBase(vm)
        remember(base, ui.nearbyFilters) { ui.categoryFiltered(base) }
    } else emptyList()
    // a shared list's places: while its panel is open, also under a place opened from it
    val sharedShown = sharedList?.places.orEmpty().takeIf { Panel.SHARED_LIST in ui.stack && (ui.panel == Panel.SHARED_LIST || ui.panel == Panel.PLACE) }.orEmpty()
    LaunchedEffect(c, ui.place, ui.to, ui.from, ui.via, categoryShown, ui.along, ui.meeting, ui.meetingFor, prefs.mode, ui.ev, ui.panel, ui.tripCard, navigating, destination, prefs.transit, ui.liveView?.position, sharedShown, ui.addPlace, parked) {
        val markers = buildList {
            parked?.let { add(org.openwebmap.app.core.model.Place(id = PARKED_ID, name = "", lngLat = it) to "parked") }
            // the watched live location, with or without a trip (web: LiveView's blue dot)
            ui.liveView?.position?.let { add(org.openwebmap.app.core.model.Place(id = "live", name = liveName, lngLat = LngLat(it.lon, it.lat)) to "live") }
            if (navigating) {
                destination?.let { add(it to "destination") }
            } else {
                categoryShown.forEach { add(it to "result") }
                // (web: SharedListMarkers' purple dots)
                sharedShown.forEach { add(it.place to "shared") }
                if (ui.besideCard.panel in ROUTE_PANELS) {
                    ui.from?.let { add(it to "start") }
                    // a train plan goes from start to destination: the stops on the way are the car's
                    if (!prefs.transit) ui.via.forEach { add(it to "stop") }
                    ui.to?.let { add(it to "destination") }
                    // what was found along the route (web: AlongRoute.tsx's purple dots)
                    if (!prefs.transit) ui.along?.places?.forEach { add(it.place to "along") }
                    // the fair places to meet (web: TripTools' numbered markers)
                    if (!prefs.transit) ui.meetingShown(prefs.mode).forEach { add(it.place to "meet") }
                    // the suggested charging stops, before they are added (web: EvStops.tsx's green dots)
                    if (!prefs.transit) ui.ev?.stops?.forEach { add(org.openwebmap.app.core.model.Place(id = it.location.id, name = it.location.name.orEmpty(), lngLat = it.location.at) to "charge") }
                    if (ui.tripCard) ui.place?.let { add(it to "overTrip") }
                } else if (ui.panel == Panel.ADD_PLACE) {
                    ui.addPlace?.let { add(org.openwebmap.app.core.model.Place(id = "addPlace", name = "", lngLat = it.at) to "selected") }
                } else if (ui.panel != Panel.MEASURE) {
                    if (ui.overTrip) {
                        ui.from?.let { add(it to "start") }
                        if (!prefs.transit) ui.via.forEach { add(it to "stop") }
                        ui.to?.let { add(it to "destination") }
                    }
                    ui.place?.let { add(it to if (ui.overTrip) "overTrip" else "selected") }
                }
            }
        }
        c.setMarkers(markers)
    }
    // Fitting the planned route also resets tilt and bearing. A separate reset would cancel the fit.
    val margin = with(LocalDensity.current) { 56.dp.roundToPx() }
    var wasNavigating by remember(c) { mutableStateOf(false) }
    LaunchedEffect(c, navigating) {
        if (!navigating) {
            val preview = ui.route?.takeIf { wasNavigating && ui.panel == Panel.DIRECTIONS }
            if (preview != null) c.fit(bboxOf(preview.shape), margin, routePreview = true) else c.resetNorth()
        }
        wasNavigating = navigating
    }
    MotionEffects(c, nav, shownFix, headingState, ui.navCamera, nav3d, ui.following, prefs.navigationNorthUp)
}

@Composable
private fun MotionEffects(
    c: MapController,
    trip: State<NavState?>,
    shownFix: State<Fix?>,
    headingState: State<Double?>,
    navCamera: NavCamera,
    nav3d: Boolean,
    following: Boolean,
    northUp: Boolean,
) {
    val nav = trip.value
    val navigating = nav != null
    val turns = remember(c) { TurnGuide() }
    LaunchedEffect(c, nav?.route, nav?.progress, nav?.turnShown, navCamera, nav3d) {
        c.setTurn(turns.arrow(nav.takeIf { navCamera == NavCamera.FOLLOW && nav3d }))
    }
    LaunchedEffect(c, nav?.congestion) { c.setCongestion(nav?.congestion ?: emptyList()) }
    // the way driven in another colour than the way ahead, up to where the position is drawn
    LaunchedEffect(c, nav?.route, nav?.progress) {
        c.setTraveled(nav?.route?.shape, nav?.progress?.takeIf { it.onRoute }?.snap)
    }
    // The camera can face north independently of the direction shown by the puck.
    val navPosition = nav?.position
    // Fit once on entry and again on a reroute. Fixes still move the car without moving the map.
    val margin = with(LocalDensity.current) { 36.dp.roundToPx() }
    LaunchedEffect(c, navCamera, nav?.route) {
        if (nav == null || navCamera != NavCamera.OVERVIEW || nav.arrived) return@LaunchedEffect
        val snap = nav.progress?.takeIf { it.onRoute }?.snap
        val shape = nav.route.shape
        val ahead = if (snap == null) shape else shape.subList(snap.index + 1, shape.size)
        c.fit(bboxOf(ahead + listOfNotNull(navPosition, nav.destination?.lngLat)), margin)
    }
    val takenMs = remember(nav?.fix) { nav?.fix.rideTimeMs() }
    val missedTurn = remember(nav?.route) { MissedTurn() }
    // (each new position, also from the same place: the vehicle stands now)
    LaunchedEffect(c, navPosition, takenMs, nav?.route, navCamera, navigating, nav3d, northUp, nav?.arrived) {
        // (also while the camera is elsewhere: a turn missed then is missed)
        val view = nav?.rideView(takenMs, missedTurn, northUp, nav3d)
        if (nav == null || navCamera != NavCamera.FOLLOW || nav.arrived) {
            c.stopFollowing()
            return@LaunchedEffect
        }
        if (view != null) c.ride(view, nav.route.shape)
    }
    // On leaving a trip, reset the camera before following the device again.
    PositionEffects(c, nav, shownFix, headingState, following)
}

/** Compass updates move the beam independently of the vehicle or walking direction. */
@Composable
private fun PositionEffects(c: MapController, nav: NavState?, shownFix: State<Fix?>, headingState: State<Double?>, following: Boolean) {
    val fix = if (nav == null) shownFix.value else null
    val here = nav?.position ?: fix?.lngLat
    val heading = if (nav == null || nav.route.mode == TravelMode.WALK) headingState.value else null
    val declination = remember(here, heading != null) {
        if (here != null && heading != null) declinationAt(here) else 0.0
    }
    val compass = heading?.let { (it + declination).mod(360.0) }
    val puck = if (nav != null) nav.navigationPuck(compass) else fix?.let { MePuck(it.lngLat, it.accuracyM, null, compass) }
    LaunchedEffect(c, puck) { c.setMe(puck) }
    // (a fix that holds the dot where it is doesn't move the camera either)
    LaunchedEffect(c, fix?.lngLat, following) {
        if (!following) return@LaunchedEffect
        // close enough to see where one is: "show my location" from the country view zooms in
        fix?.let { c.flyTo(it.lngLat, zoom = maxOf(c.zoom, 15.0), durationMs = 600) }
    }
}

/** Runs the view model's one-off camera moves on the map. */
@Composable
private fun CameraCommands(vm: AppViewModel, controller: MapController?) {
    val c = controller ?: return
    // (the map buttons' column is in the camera's padding already)
    val margin = with(LocalDensity.current) { 56.dp.roundToPx() }
    LaunchedEffect(c) {
        vm.camera.collect { command ->
            when (command) {
                is CameraCommand.FlyTo -> c.flyTo(command.at, command.zoom)
                is CameraCommand.JumpTo -> c.jumpTo(command.at, command.zoom)
                is CameraCommand.Fit -> {
                    val ui = vm.ui.value
                    c.fit(command.box, margin, command.animate, routePreview = ui.panel == Panel.DIRECTIONS && ui.routes.isNotEmpty())
                }
                CameraCommand.ResetNorth -> c.resetNorth()
                is CameraCommand.ZoomBy -> c.zoomBy(command.delta)
                is CameraCommand.Reveal -> c.reveal(command.at)
            }
        }
    }
}

@Composable
private fun NoServerCard(modifier: Modifier, onOpenSettings: () -> Unit) {
    Surface(
        modifier.padding(24.dp).testTag("noServerCard"),
        shape = MaterialTheme.shapes.large,
        shadowElevation = 6.dp,
        tonalElevation = 2.dp,
    ) {
        Column(Modifier.padding(20.dp)) {
            androidx.compose.material3.Text(stringResource(R.string.noServerTitle), style = MaterialTheme.typography.titleMedium)
            androidx.compose.material3.Text(
                stringResource(R.string.noServerText),
                Modifier.padding(top = 8.dp, bottom = 12.dp),
                style = MaterialTheme.typography.bodyMedium,
            )
            androidx.compose.material3.Button(onClick = onOpenSettings) {
                androidx.compose.material3.Text(stringResource(R.string.settings))
            }
        }
    }
}

/** Which routes or lines run where the map was tapped: name, kind, network. */
private val RouteKind.label: Int
    get() = when (this) {
        RouteKind.HIKING -> R.string.layerHiking
        RouteKind.CYCLING -> R.string.layerCycling
        RouteKind.RAIL -> R.string.ptRail
        RouteKind.SUBURBAN -> R.string.ptSuburban
        RouteKind.SUBWAY -> R.string.ptSubway
        RouteKind.LIGHT_RAIL -> R.string.ptLightRail
        RouteKind.TRAM -> R.string.ptTram
        RouteKind.MONORAIL -> R.string.ptMonorail
        RouteKind.BUS -> R.string.ptBus
        RouteKind.FERRY -> R.string.ptFerry
    }

@Composable
private fun RoutesDialog(routes: List<WaymarkedRoute>, onStages: (WaymarkedRoute) -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.routesHere)) },
        text = {
            Column(Modifier.testTag("routesHere")) {
                for (r in routes) {
                    // (OSM text: plain text)
                    val kind = stringResource(r.kind.label)
                    Text(r.name.ifEmpty { kind }, fontWeight = FontWeight.SemiBold)
                    val network = when (r.network) {
                        RouteNetwork.INTERNATIONAL -> R.string.networkInternational
                        RouteNetwork.NATIONAL -> R.string.networkNational
                        RouteNetwork.REGIONAL -> R.string.networkRegional
                        RouteNetwork.LOCAL -> R.string.networkLocal
                        null -> null
                    }
                    Text(
                        listOfNotNull(kind.takeIf { r.name.isNotEmpty() }, network?.let { stringResource(it) }).joinToString(" · "),
                        Modifier.padding(bottom = if (r.id != null) 0.dp else 8.dp),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    // a waymarked hiking route: its Stages between two stops (HikesUi.kt)
                    if (r.id != null) {
                        TextButton(
                            {
                                onDismiss()
                                onStages(r)
                            },
                            Modifier.testTag("routeStages"),
                        ) { Text(stringResource(R.string.hikesRouteAction)) }
                    }
                }
            }
        },
        confirmButton = { TextButton(onDismiss) { Text(stringResource(R.string.close)) } },
    )
}

/** Takes every touch on it, so what is under it (faded out) doesn't react. */
private fun Modifier.consumeTouches(): Modifier = pointerInput(Unit) {
    awaitPointerEventScope {
        while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() }
    }
}
