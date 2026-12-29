package org.openwebmap.app.car

import android.content.Intent
import android.content.res.Configuration
import androidx.car.app.AppManager
import androidx.car.app.CarContext
import androidx.car.app.CarToast
import org.openwebmap.app.R
import androidx.car.app.Screen
import androidx.car.app.ScreenManager
import androidx.car.app.Session
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import org.openwebmap.app.OwmApp
import org.openwebmap.app.core.api.FlowSegment
import org.openwebmap.app.core.geo.servedRegion
import org.openwebmap.app.location.steadied
import org.openwebmap.app.map.TRAFFIC_REFRESH_MS
import org.openwebmap.app.map.TrafficFeed
import org.openwebmap.app.core.text.Incoming
import org.openwebmap.app.core.text.parseGeoUri
import org.openwebmap.app.core.text.parseNavigationUri

/** The map drawn onto the surface the host gives to navigation apps. */
private fun surfaceRenderer(carContext: CarContext): CarMapRenderer =
    SurfaceMapRenderer(carContext).also { carContext.getCarService(AppManager::class.java).setSurfaceCallback(it) }

/**
 * One connection to a car screen. It shares everything with the phone app (the same process):
 * settings, saved places, the position and the trip.
 *
 * `createRenderer`: tests put a recorder in place of the map, which needs a GPU.
 */
class OwmCarSession(private val createRenderer: (CarContext) -> CarMapRenderer = ::surfaceRenderer) : Session() {
    private var env: CarEnv? = null

    /** The first screen is on the stack: a trip that begins from now on brings its own. */
    private var rooted = false

    override fun onCreateScreen(intent: Intent): Screen {
        val container = (carContext.applicationContext as OwmApp).container
        val renderer = createRenderer(carContext)
        // live traffic beyond the route: the speeds and reports of the car's view, as the phone's map has them
        val traffic = TrafficFeed(lifecycleScope, container.traffic, container.compute).apply { setPaused(true) }
        val map = CarMap(
            renderer, container.settings, container::offlineMapHere, traffic::onView, container::offlineActive,
            roundTripPoint = { container.strings.roundTripPoint },
        ) { container.strings.language }
        lifecycleScope.launch {
            // The server can change on the phone even while the car shows another app.
            var lastServer = container.settings.serverUrl
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                // switched off on the phone, or offline: nothing asked for, nothing drawn (what
                // was known before is not of now)
                val wanted = combine(container.settings.prefs, container.offlineActiveChanges) { prefs, offline ->
                    prefs.serverUrl.takeIf { prefs.showTraffic && !offline }
                }.distinctUntilChanged()
                launch {
                    wanted.collect { server ->
                        if (server != null && server != lastServer) {
                            traffic.reset(serverChanged = true)
                            lastServer = server
                        }
                        traffic.setEnabled(server != null)
                        traffic.setPaused(false)
                    }
                }
                launch {
                    combine(traffic.flow, traffic.events, wanted) { flow, events, server ->
                        if (server != null) flow to events else emptyList<FlowSegment>() to emptyList()
                    }.collect { (flow, events) -> map.setTraffic(flow, events) }
                }
                try {
                    while (true) {
                        delay(TRAFFIC_REFRESH_MS)
                        traffic.refresh(force = true)
                    }
                } finally {
                    // The settings collector also stops here. Don't leave this view's requests
                    // running while the phone can switch gateways without us seeing it.
                    traffic.setPaused(true)
                }
            }
        }
        // the connection comes and goes, offline mode is switched on the phone, a region
        // arrives, the first position does, the car drives into another region: the map is
        // drawn from the phone or from the server accordingly
        // (it follows the position: only while the car shows us, so the device isn't asked
        // for one with another app on the car's screen)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                // Before the first fix or download, the file is null both online and offline.
                combine(container.offlineMapChanges, container.offlineActiveChanges) { _, _ -> Unit }
                    .collect { map.applyStyle() }
            }
        }
        // … and so when the server has another region than the app knew
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) { servedRegion.collect { map.applyStyle() } }
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                container.offlineActiveChanges.collect { offline -> if (!offline) container.region.refresh() }
            }
        }
        map.setDark(carContext.isDarkMode)
        val env = CarEnv(carContext, container, map)
        this.env = env
        TripReporter(env).attach(lifecycle)
        // while a car shows us, the position has to keep coming with the phone's screen off
        container.navigation.onCarConnected()
        // whose data the map is: said once when the car connects (the templates leave no
        // room on the map; the phone app has the full credits)
        CarToast.makeText(carContext, R.string.attribution, CarToast.LENGTH_LONG).show()
        lifecycleScope.launch {
            // navigation had to take a road that is closed to cars at this hour, or through a
            // closure: on every host, also muted (the line beside the arrival needs a newer host)
            env.drives.map { it?.route?.takeIf { r -> restrictionText(r) != null } }.distinctUntilChanged().collect { route ->
                val text = route?.let(::restrictionText)
                if (text != null) CarToast.makeText(carContext, text, CarToast.LENGTH_LONG).show()
            }
        }
        lifecycleScope.launch {
            // Android refused the location service (phone locked): said on whatever screen is
            // up, also before any trip; the navigation screen keeps it beside the arrival
            container.navigation.serviceRefused.collect { refused ->
                if (refused) CarToast.makeText(carContext, R.string.navServiceRefused, CarToast.LENGTH_LONG).show()
            }
        }
        lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onDestroy(owner: LifecycleOwner) {
                    container.navigation.onCarDisconnected()
                    renderer.destroy()
                }
            },
        )
        lifecycleScope.launch { env.drives.collect(map::onNav) }
        lifecycleScope.launch {
            // a trip started on the phone shows here as well; one started here says so itself
            env.drives.map { it != null }.distinctUntilChanged().collect { navigating ->
                if (navigating && rooted) env.showNavigation()
            }
        }
        lifecycleScope.launch {
            // the dot on the map: the device is only asked for its position while the car shows us
            repeatOnLifecycle(Lifecycle.State.STARTED) { container.location.fixes.steadied().collect(map::onFix) }
        }

        // what the driver sees first is the last of these; the others are under it for "back"
        val screens = ArrayList<Screen>()
        screens += MainScreen(env)
        if (env.drive != null) screens += NavigationScreen(env)
        val target = target(intent)
        // a trip that never ended (the car is what reconnects by itself after a crash)
        val keeper = container.tripKeeper
        if (target == null) keeper.look()
        val asked = keeper.question.value?.takeIf { target == null && it.trip.mode.motorised }
        if (asked != null) screens += ContinueTripScreen(env)
        target?.let { screens += RoutePreviewScreen(env, it) }
        val manager = carContext.getCarService(ScreenManager::class.java)
        lifecycleScope.launch {
            container.settings.prefs.map { it.distanceUnits }.distinctUntilChanged().drop(1).collect {
                manager.top.invalidate()
            }
        }
        screens.dropLast(1).forEach(manager::push)
        rooted = true
        lifecycleScope.launch {
            // read from the phone's storage a moment later (over the map only: not over what the driver opened meanwhile)
            keeper.question.map { it?.trip }.distinctUntilChanged().collect { trip ->
                if (trip?.mode?.motorised == true && trip !== asked?.trip && manager.stackSize == 1) manager.push(ContinueTripScreen(env))
            }
        }
        return screens.last()
    }

    override fun onNewIntent(intent: Intent) {
        val env = env ?: return
        val target = target(intent)
        if (target == null) {
            // no destination: a tap on our turn in the car's rail. Back to the trip, if "back"
            // had left its screen.
            if (env.drive != null) env.showNavigation()
            return
        }
        val screens = carContext.getCarService(ScreenManager::class.java)
        // on top of the map, or of the trip under way (which "Start" then replaces)
        while (screens.stackSize > 1 && screens.top !is NavigationScreen) screens.pop()
        screens.push(RoutePreviewScreen(env, target))
    }

    /**
     * Where a navigation intent wants to go: `geo:` and `google.navigation:` links, as the
     * assistant ("navigate to …") and other apps send them. In the car both mean "take me
     * there": there is no place card to show first.
     */
    private fun target(intent: Intent): RoutePreviewScreen.Target? {
        if (intent.action != CarContext.ACTION_NAVIGATE) return null
        val uri = intent.dataString ?: return null
        return when (val incoming = parseGeoUri(uri) ?: parseNavigationUri(uri)) {
            is Incoming.Spot -> RoutePreviewScreen.Target.Known(pinPlace(incoming.lngLat, incoming.name))
            is Incoming.Query -> RoutePreviewScreen.Target.Query(incoming.query)
            is Incoming.Live, is Incoming.Open, is Incoming.Import, is Incoming.PlaceList, is Incoming.Directions,
            is Incoming.SharedDirections, Incoming.UnsupportedLink, null -> null
        }
    }

    override fun onCarConfigurationChanged(newConfiguration: Configuration) {
        // day and night; setDark loads the style again, which also takes a new language's labels
        env?.map?.setDark(carContext.isDarkMode)
    }
}
