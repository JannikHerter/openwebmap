package org.openwebmap.app

import android.Manifest
import android.content.Intent
import android.os.Build
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalDensity
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import kotlinx.coroutines.flow.map
import org.openwebmap.app.core.text.Incoming
import org.openwebmap.app.core.text.parseGeoUri
import org.openwebmap.app.core.text.parseNavigationUri
import org.openwebmap.app.core.text.parseShared
import org.openwebmap.app.ui.AppViewModel
import org.openwebmap.app.ui.Fold
import org.openwebmap.app.ui.OwmScreen
import org.openwebmap.app.ui.OwmTheme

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
            runCatching {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
            }
        }
        askedBefore = true
    }
    private var afterPermission = AfterPermission.LOCATE

    /** The first refusal is an answer; from the second on the dialog may not even appear. */
    private var askedBefore = false

    private enum class AfterPermission { LOCATE, ROUTE }

    /** The navigation notification needs asking for on Android 13+; navigation works without. */
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // only a fresh start reads its intent: after a rotation it was handled already
        if (savedInstanceState == null) handleIntent(intent)
        val folds = WindowInfoTracker.getOrCreate(this).windowLayoutInfo(this)
            .map { info -> info.displayFeatures.filterIsInstance<FoldingFeature>().firstOrNull() }
        setContent {
            val prefs by vm.prefs.collectAsStateWithLifecycle()
            val nav by vm.nav.collectAsStateWithLifecycle()
            val feature by remember { folds }.collectAsStateWithLifecycle(initialValue = null)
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
            androidx.compose.runtime.LaunchedEffect(nav != null) {
                val ask = (application as OwmApp).container.askForNotifications
                if (nav != null && ask && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
            }
            OwmTheme(prefs.theme) {
                OwmScreen(
                    vm = vm,
                    fold = fold,
                    requestLocation = {
                        afterPermission = if (vm.ui.value.to != null) AfterPermission.ROUTE else AfterPermission.LOCATE
                        locationPermission.launch(
                            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
                        )
                    },
                )
            }
        }
    }

    override fun onStart() {
        super.onStart()
        // from the phone's screen Android allows what it refused in the background: the
        // service that keeps positions coming for a trip or a connected car
        (application as OwmApp).container.navigation.retryService()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        incomingFrom(intent)?.let(vm::onIncoming)
    }
}

/** `CarContext.ACTION_NAVIGATE`, as a constant the phone side needs no car context for. */
private const val CAR_ACTION_NAVIGATE = "androidx.car.app.action.NAVIGATE"

/** What another app asked for with this intent: a `geo:` or navigation link, or shared text. */
fun incomingFrom(intent: Intent?): Incoming? {
    intent ?: return null
    return when (intent.action) {
        Intent.ACTION_VIEW -> {
            val uri = intent.dataString ?: return null
            parseGeoUri(uri) ?: parseNavigationUri(uri)
        }
        // "navigate to" from the car's side arriving on the phone: directions, not just the place
        CAR_ACTION_NAVIGATE -> {
            val uri = intent.dataString ?: return null
            when (val target = parseGeoUri(uri) ?: parseNavigationUri(uri)) {
                is Incoming.Spot -> target.copy(navigate = true)
                is Incoming.Query -> target.copy(navigate = true)
                null -> null
            }
        }
        Intent.ACTION_SEND -> parseShared(
            intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty(),
            intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty(),
        )
        else -> null
    }
}
