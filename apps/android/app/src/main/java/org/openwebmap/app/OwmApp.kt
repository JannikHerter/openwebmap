package org.openwebmap.app

import android.app.Application
import android.content.Context
import android.util.Log
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import okhttp3.OkHttpClient
import org.openwebmap.app.data.Images
import org.openwebmap.app.data.mapHttpClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.openwebmap.app.core.api.Geocoder
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.PlacesApi
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.api.TransitApi
import org.openwebmap.app.core.nav.NavigationSession
import org.openwebmap.app.data.AndroidStrings
import org.openwebmap.app.data.OkHttpApi
import org.openwebmap.app.data.PlaceStore
import org.openwebmap.app.data.Settings
import org.openwebmap.app.location.LocationProvider
import org.openwebmap.app.location.LocationSource
import org.openwebmap.app.nav.NavigationController
import org.openwebmap.app.nav.TtsVoice

/**
 * Everything that lives as long as the process, built by hand (no DI framework: there is one
 * of each). The phone UI and the Android Auto screens share it, so a trip started on one
 * shows on the other.
 */
class AppContainer(context: Context, httpOverride: Http? = null, locationOverride: LocationProvider? = null) {
    /**
     * An error nobody expected (an answer in a shape we didn't foresee) ends the job it
     * happened in, not the app: a trip under way keeps its route and its voice.
     */
    private val unexpected = CoroutineExceptionHandler { _, e -> Log.e("OpenWebMap", "unexpected error", e) }
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + unexpected)
    val settings = Settings(context)
    val strings = AndroidStrings(context)
    val http: Http = httpOverride ?: OkHttpApi { settings.serverUrl }

    /** The one HTTP client of every map view (phone and car): see `mapHttpClient`. */
    val mapHttp: OkHttpClient by lazy { mapHttpClient { settings.serverUrl } }

    val geocoder = Geocoder(http) { strings.language }
    val router = Router(http, { strings.locale }, strings::arriveAtStop)
    val traffic = TrafficApi(http)
    val transit = TransitApi(http) { strings.language }
    val placeInfo = PlacesApi(http) { strings.language }
    val images = Images(http)
    val places = PlaceStore(context, scope)
    val location: LocationProvider = locationOverride ?: LocationSource(context, scope)

    /** How fast a simulated drive goes, in multiples of the route's own speed (tests go faster). */
    var simulationSpeedup = 4.0

    /** Ask to show notifications when navigation starts (UI tests can't answer system dialogs). */
    var askForNotifications = true
    private val voice = TtsVoice(context) { strings.locale }
    val navigation = NavigationController(
        context, scope, NavigationSession(scope, router, traffic, strings, voice), location, voice, settings,
    )
}

class OwmApp : Application() {
    /** Replaceable before first use: instrumented tests put a container with canned answers here. */
    var containerOverride: AppContainer? = null
    private val default by lazy { AppContainer(this) }
    val container: AppContainer get() = containerOverride ?: default
}
