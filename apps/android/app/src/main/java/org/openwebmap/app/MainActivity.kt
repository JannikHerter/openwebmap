package org.openwebmap.app

import android.Manifest
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.core.text.Incoming
import org.openwebmap.app.core.text.NavigationMode
import org.openwebmap.app.core.text.parseGeoUri
import org.openwebmap.app.core.text.parseNavigationUri
import org.openwebmap.app.core.text.parseShared
import org.openwebmap.app.core.text.liveIn
import org.openwebmap.app.core.text.placeLinkIn
import org.openwebmap.app.core.text.directionsLinkIn
import org.openwebmap.app.core.text.sharedListIn
import org.openwebmap.app.core.text.transferIn
import org.openwebmap.app.data.OfflineDownload
import org.openwebmap.app.data.resolvesToLan
import org.openwebmap.app.nav.TripService
import org.openwebmap.app.parking.ACTION_OPEN_PARKING
import org.openwebmap.app.parking.ACTION_WALK_TO_CAR
import org.openwebmap.app.ui.AppViewModel
import org.openwebmap.app.ui.Fold
import org.openwebmap.app.ui.OwmScreen
import org.openwebmap.app.ui.LocalDistanceUnits
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.ui.ROUTE_SHORTCUT
import org.openwebmap.app.ui.isDark

class MainActivity : ComponentActivity() {
    private val vm: AppViewModel by viewModels()

    private val locationPermission = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted.values.any { it }) {
            vm.onPermissionChanged()
            when (afterPermission) {
                AfterPermission.LOCATE -> vm.locate()
                AfterPermission.ROUTE -> vm.loadRoutes()
            }
        } else if (!shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION) && askedBefore) {
            // refused for good: Android shows no dialog any more, only its settings can allow it
            // (said first, with a button to them: not a jump into the settings unexplained)
            vm.onLocationRefused()
        }
        vm.onLocationAnswered()
        askedBefore = true
        answered()
    }
    private var afterPermission = AfterPermission.LOCATE

    /** The first refusal is an answer; from the second on the dialog may not even appear. */
    private var askedBefore = false

    /** What location access was when the activity last looked (see onStart). */
    private var hadLocationPermission = false

    private enum class AfterPermission { LOCATE, ROUTE }

    /**
     * One of our permission dialogs is open. Android answers a second request made meanwhile
     * with "refused" at once, so the three kinds (location, local network, notifications) wait
     * their turn in `waiting`.
     */
    private var asking = false

    /** Each opens its dialog if it is still needed (true), or has nothing to ask any more. */
    private val waiting = ArrayDeque<() -> Boolean>()

    private fun ask(request: () -> Boolean) {
        waiting.addLast(request)
        askNext()
    }

    private fun askNext() {
        while (!asking) asking = (waiting.removeFirstOrNull() ?: return)()
    }

    /** A dialog was answered: the next one may open. */
    private fun answered() {
        asking = false
        askNext()
    }

    /**
     * Android 17: a server in the home network is only reachable with the "devices in your
     * network" permission. Asked when such a server is set, and whenever the app comes to the
     * screen while it is missing (the same name may be a home address only at home).
     */
    private val localNetworkPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        hadLocalNetwork = granted
        if (granted) vm.onServerReachable() else vm.onLocalNetworkRefused()
        answered()
    }

    /** The server the question was last put for: once per server while this activity lives. */
    private var askedLocalNetworkFor: String? = null

    /** What access to the local network was when the activity last looked. */
    private var hadLocalNetwork = false

    private fun hasLocalNetwork() =
        Build.VERSION.SDK_INT < 37 || checkSelfPermission(ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED

    private fun checkLocalNetwork() {
        if (Build.VERSION.SDK_INT < 37) return
        if (hasLocalNetwork()) {
            // allowed in the system settings meanwhile: what could not load can now
            if (!hadLocalNetwork) vm.onServerReachable()
            hadLocalNetwork = true
            return
        }
        hadLocalNetwork = false
        val serverUrl = vm.prefs.value.serverUrl
        if (askedLocalNetworkFor == serverUrl) return
        lifecycleScope.launch {
            // a name may only turn out to be at home when it is looked up
            if (!withContext(Dispatchers.IO) { resolvesToLan(serverUrl) }) return@launch
            ask {
                val needed = askedLocalNetworkFor != serverUrl && !hasLocalNetwork() &&
                    lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
                if (needed) {
                    askedLocalNetworkFor = serverUrl
                    localNetworkPermission.launch(ACCESS_LOCAL_NETWORK)
                }
                needed
            }
        }
    }

    /** The navigation notification needs asking for on Android 13+; navigation works without. */
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            (application as OwmApp).container.run {
                navigation.onNotificationsAllowed()
                // due already, and not shown so far
                settings.prefs.value.parked?.takeIf { it.untilMs != null }?.let { parkingReminder.sync(it, clock()) }
            }
            // (it began while they were not, and what it said then was not seen)
            if (vm.following.value != null) TripService.start(this)
        }
        answered()
    }

    /** Once per trip. */
    private var askedForNotifications = false

    private val offline get() = (application as OwmApp).container.offline
    private fun isDownloading(download: OfflineDownload?) = download?.showsNotification == true

    /** Whether a region is downloading (the service shows it in a notification). */
    private fun downloading() = offline.download.map(::isDownloading).distinctUntilChanged()

    private fun askForNotifications() = ask {
        val needed = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !askedForNotifications &&
            (vm.nav.value != null || vm.following.value != null || vm.prefs.value.timeline || isDownloading(offline.download.value) || vm.parkingEnds()) &&
            (application as OwmApp).container.askForNotifications &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        if (needed) {
            askedForNotifications = true
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        needed
    }

    private fun askForLocation() = ask {
        afterPermission = if (vm.ui.value.to != null) AfterPermission.ROUTE else AfterPermission.LOCATE
        locationPermission.launch(
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
        )
        true
    }

    /**
     * The trip ended while the app showed over the lock screen: the app is covered until the
     * phone is unlocked. Android brings the lock back with an animation, and without the cover
     * the map screen (with the saved places on it) would show for a moment.
     */
    private val coveredAfterTrip = mutableStateOf(false)

    private val locked get() = getSystemService(KeyguardManager::class.java).isKeyguardLocked

    @Suppress("DEPRECATION") // the window flag is how Android 8.0 knew it
    private fun showOverLockScreen(show: Boolean) {
        if (!show && locked) coveredAfterTrip.value = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(show)
        } else {
            if (show) window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
        }
    }

    private fun applySystemBars(dark: Boolean) {
        val transparent = android.graphics.Color.TRANSPARENT
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(transparent, transparent) { dark },
            // the scrims of enableEdgeToEdge's default, for three-button navigation
            navigationBarStyle = SystemBarStyle.auto(LIGHT_SCRIM, DARK_SCRIM) { dark },
        )
    }

    /**
     * Closes a keyboard that comes up when nothing takes text any more. A slow one does, after
     * a place was picked right after opening search: Compose asks to hide it when the search
     * field goes, which is lost while it is still starting (seen on Android 11). It stayed over
     * the place card and lifted the sheet: a tap meant for "Directions" could open a photo's page.
     */
    private fun closeStrayKeyboard() {
        val ime = WindowInsetsCompat.Type.ime()
        ViewCompat.setOnApplyWindowInsetsListener(findViewById<View>(android.R.id.content)) { view, insets ->
            // (without the window's focus it is the keyboard of a dialog, or of another app beside this one)
            if (insets.isVisible(ime) && hasWindowFocus() && currentFocus?.onCheckIsTextEditor() != true) {
                WindowCompat.getInsetsController(window, view).hide(ime)
            }
            insets
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        closeStrayKeyboard()
        // only a fresh start reads its intent: after a rotation it was handled already
        if (savedInstanceState == null) handleIntent(intent)
        if (vm.following.value == null) TripService.clear(this)
        hadLocalNetwork = hasLocalNetwork()
        val folds = WindowInfoTracker.getOrCreate(this).windowLayoutInfo(this)
            .map { info -> info.displayFeatures.filterIsInstance<FoldingFeature>().firstOrNull() }
        // during a trip the navigation shows over the lock screen, as in Google Maps: woken in
        // its holder, the phone shows the next turn without being unlocked. Only the
        // navigation, which leads nowhere else (no panels, no saved places); once the trip
        // ends or arrives, the lock is back. Not only while started: the trip can end with
        // the screen off.
        lifecycleScope.launch {
            vm.nav.map { it != null && !it.arrived }.distinctUntilChanged().collect(::showOverLockScreen)
        }
        setContent {
            val prefs by vm.screenPrefs.collectAsStateWithLifecycle()
            val nav = vm.nav.collectAsStateWithLifecycle()
            val navigating by remember(nav) { derivedStateOf { nav.value != null } }
            // Start in the same pane after recreation. A frame without the hinge would discard
            // the old panel's retained state (including a review being published).
            var feature by retain { mutableStateOf<FoldingFeature?>(null) }
            androidx.compose.runtime.LaunchedEffect(folds) {
                lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { folds.collect { feature = it } }
            }
            // whenever another server is set (and at the start, like onStart)
            androidx.compose.runtime.LaunchedEffect(prefs.serverUrl) { checkLocalNetwork() }
            val density = LocalDensity.current.density
            val fold = feature?.let {
                Fold(
                    left = it.bounds.left / density,
                    top = it.bounds.top / density,
                    right = it.bounds.right / density,
                    bottom = it.bounds.bottom / density,
                    vertical = it.orientation == FoldingFeature.Orientation.VERTICAL,
                    halfOpened = it.state == FoldingFeature.State.HALF_OPENED,
                    separating = it.isSeparating,
                )
            }
            // once per trip: the notification with the next turn (Android 13+ asks)
            androidx.compose.runtime.LaunchedEffect(navigating) {
                if (navigating) askForNotifications() else askedForNotifications = false
            }
            // a region downloading: its notification shows how far it is, also with the app closed
            val downloading by remember { downloading() }.collectAsStateWithLifecycle(initialValue = false)
            androidx.compose.runtime.LaunchedEffect(downloading) {
                if (downloading) askForNotifications()
            }
            // a trip by public transport: its notification shows the next step
            val following = vm.following.collectAsStateWithLifecycle().value != null
            androidx.compose.runtime.LaunchedEffect(following) {
                if (following) askForNotifications()
            }
            // the app's own theme can differ from the system's: the status bar icons follow
            // the app (dark icons over the light map, light ones over the dark map)
            val dark = isDark(prefs.theme)
            androidx.compose.runtime.LaunchedEffect(dark) { applySystemBars(dark) }
            // the timeline switched on: its notification says that it records (and pauses)
            androidx.compose.runtime.LaunchedEffect(prefs.timeline) {
                if (prefs.timeline) askForNotifications()
            }
            // a parking time's end was set: its reminder is a notification
            androidx.compose.runtime.LaunchedEffect(prefs.parked?.untilMs) {
                if (vm.parkingEnds()) askForNotifications()
            }
            OwmTheme(prefs.theme, prefs.accent, prefs.deviceColors) {
                CompositionLocalProvider(LocalDistanceUnits provides prefs.distanceUnits) {
                    OwmScreen(
                        vm = vm,
                        fold = fold,
                        requestLocation = ::askForLocation,
                    )
                }
            }
            if (coveredAfterTrip.value) Box(Modifier.fillMaxSize().background(Color.Black))
        }
    }

    override fun onStart() {
        super.onStart()
        uncoverIfUnlocked()
        // access may have been given (or taken) in the system settings meanwhile: listeners
        // that started without it would wait forever
        val allowed = vm.hasLocationPermission
        if (allowed != hadLocationPermission) {
            hadLocationPermission = allowed
            vm.onPermissionChanged()
        }
        // from the phone's screen Android allows what it refused in the background: the
        // service that keeps positions coming for a trip or a connected car
        (application as OwmApp).container.navigation.retryService()
        // the timeline, if it is on and Android ended its recording (only from here may it start)
        (application as OwmApp).container.timeline.onAppVisible()
        checkLocalNetwork()
        vm.onStarted()
        (application as OwmApp).container.updates.let {
            it.visible = true
            it.checkIfDue()
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // unlocked without the app having been stopped (the lock was put back and taken away
        // again at once)
        if (hasFocus) uncoverIfUnlocked()
    }

    private fun uncoverIfUnlocked() {
        if (coveredAfterTrip.value && !locked) coveredAfterTrip.value = false
    }

    override fun onStop() {
        vm.onStopped()
        (application as OwmApp).container.updates.visible = false
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        if (intent?.action == ROUTE_SHORTCUT) {
            val id = intent.getStringExtra("id").orEmpty()
            val link = getSharedPreferences(ROUTE_SHORTCUT, MODE_PRIVATE).getString(id, null)
            val trip = link?.let(::directionsLinkIn)
            if (trip != null) vm.onIncoming(trip)
            else android.widget.Toast.makeText(this, R.string.pinRouteFailed, android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        // from the timeline's notifications
        if (intent?.action == org.openwebmap.app.timeline.ACTION_OPEN_TIMELINE) {
            vm.openTimeline()
            return
        }
        when (intent?.action) {
            // from the notifications of a trip by public transport
            org.openwebmap.app.nav.ACTION_OPEN_TRIP -> return vm.openFollowing()
            // from the reminder of a parking time's end
            ACTION_OPEN_PARKING -> return vm.openParkedCar(walk = false)
            ACTION_WALK_TO_CAR -> return vm.openParkedCar(walk = true)
        }
        // from the update notification: download it, then the installer
        if (intent?.action == org.openwebmap.app.update.ACTION_UPDATE) {
            val updates = (application as OwmApp).container.updates
            if (updates.isOwnTap(intent)) updates.update()
            return
        }
        incomingFrom(intent, (application as OwmApp).container.settings.serverUrl)?.let(vm::onIncoming)
    }
}

/** Android 17's permission for connections into the local network (no constant below API 37). */
private const val ACCESS_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

/** `CarContext.ACTION_NAVIGATE`, as a constant the phone side needs no car context for. */
private const val CAR_ACTION_NAVIGATE = "androidx.car.app.action.NAVIGATE"

/**
 * What another app asked for with this intent: a `geo:` or navigation link, a link of our
 * server (`serverUrl`), or shared text.
 */
fun incomingFrom(intent: Intent?, serverUrl: String): Incoming? {
    intent ?: return null
    return when (intent.action) {
        Intent.ACTION_VIEW -> {
            val uri = intent.dataString ?: return null
            parseGeoUri(uri) ?: parseNavigationUri(uri) ?: liveIn(uri, serverUrl) ?: transferIn(uri)?.let(Incoming::Import) ?: sharedListIn(uri)?.let(Incoming::PlaceList) ?: placeLinkIn(uri) ?: directionsLinkIn(uri)
        }
        // The car's "navigate to" arriving on the phone uses driving, as on the car screen.
        CAR_ACTION_NAVIGATE -> {
            val uri = intent.dataString ?: return null
            when (val target = parseGeoUri(uri) ?: parseNavigationUri(uri)) {
                is Incoming.Spot -> target.copy(navigation = NavigationMode.DRIVE)
                is Incoming.Query -> target.copy(navigation = NavigationMode.DRIVE)
                is Incoming.Live, is Incoming.Open, is Incoming.Import, is Incoming.PlaceList, is Incoming.Directions,
                is Incoming.SharedDirections, Incoming.UnsupportedLink, null -> null
            }
        }
        Intent.ACTION_SEND -> {
            val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
            // a live location link shared to the app (from a messenger: any server's links reach
            // the app this way, without the system's verified links)
            liveIn(text, serverUrl) ?: transferIn(text)?.let(Incoming::Import) ?: sharedListIn(text)?.let(Incoming::PlaceList) ?: placeLinkIn(text) ?: directionsLinkIn(text) ?: parseShared(intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty(), text)
        }
        else -> null
    }
}

private val LIGHT_SCRIM = android.graphics.Color.argb(0xe6, 0xFF, 0xFF, 0xFF)
private val DARK_SCRIM = android.graphics.Color.argb(0x80, 0x1b, 0x1b, 0x1b)
