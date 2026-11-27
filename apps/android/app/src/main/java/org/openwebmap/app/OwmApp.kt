package org.openwebmap.app

import android.app.Application
import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.openwebmap.app.core.api.Geocoder
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.nav.NavigationSession
import org.openwebmap.app.data.AndroidStrings
import org.openwebmap.app.data.OkHttpApi
import org.openwebmap.app.data.PlaceStore
import org.openwebmap.app.data.Settings
import org.openwebmap.app.location.LocationSource
import org.openwebmap.app.nav.NavigationController
import org.openwebmap.app.nav.TtsVoice

/**
 * Everything that lives as long as the process, built by hand (no DI framework: there is one
 * of each). The phone UI and the Android Auto screens share it, so a trip started on one
 * shows on the other.
 */
class AppContainer(context: Context, httpOverride: Http? = null) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val settings = Settings(context)
    val strings = AndroidStrings(context)
    val http: Http = httpOverride ?: OkHttpApi { settings.serverUrl }
    val geocoder = Geocoder(http) { strings.language }
    val router = Router(http, { strings.locale }, strings::arriveAtStop)
    val traffic = TrafficApi(http)
    val places = PlaceStore(context, scope)
    val location = LocationSource(context, scope)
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
