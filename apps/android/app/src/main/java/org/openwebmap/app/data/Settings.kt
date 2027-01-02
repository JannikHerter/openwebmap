package org.openwebmap.app.data

import android.content.Context
import org.openwebmap.app.core.nav.ParkedCar
import org.openwebmap.app.core.nav.VoiceMode
import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.openwebmap.app.BuildConfig
import org.openwebmap.app.core.api.TripPrices
import org.openwebmap.app.core.api.VehicleKind
import org.openwebmap.app.core.api.lenientJson
import org.openwebmap.app.core.model.CarFuel
import org.openwebmap.app.core.model.OwnVehicle
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.chosen
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.text.DistanceUnits

enum class ThemeChoice { SYSTEM, LIGHT, DARK }

/** The colour of buttons, switches and what is chosen (ui/Theme.kt): the brand's green or another. */
enum class Accent { GREEN, TEAL, BLUE, PURPLE, PINK, ORANGE }

enum class BaseLayer { MAP, SATELLITE }

data class Prefs(
    /** The OpenWebMap server (gateway) without a trailing slash; empty: none set yet. */
    val serverUrl: String,
    val theme: ThemeChoice = ThemeChoice.SYSTEM,
    val accent: Accent = Accent.GREEN,
    /** Android 12+: the device's accent (Material You, from the wallpaper) instead of [accent]. */
    val deviceColors: Boolean = false,
    val baseLayer: BaseLayer = BaseLayer.MAP,
    val showTraffic: Boolean = true,
    val alwaysShowScale: Boolean = false,
    /** The rain radar over the map (DWD). */
    val radar: Boolean = false,
    /** Relief, contour lines, routes, indoor maps and the year of the aerial photos. */
    val layers: MapLayers = MapLayers(),
    /** The layers whose legend is folded to a button (ui/LayerLegend.kt). */
    val foldedLegends: Set<String> = emptySet(),
    val voiceMuted: Boolean = false,
    /** Remember what Android Auto's one-tap mute should restore. */
    val alertsOnly: Boolean = false,
    val distanceUnits: DistanceUnits = DistanceUnits.KILOMETRES,
    val mode: TravelMode = TravelMode.CAR,
    /** Directions by public transport (the fourth tab beside the three modes of the router). */
    val transit: Boolean = false,
    val preferredModes: Set<VehicleKind> = emptySet(),
    /** Step-free: walking routes for a wheelchair, and step-free walks in public transport. */
    val wheelchair: Boolean = false,
    /** Public transport: local and regional transport only (no ICE, IC/EC, long-distance buses). */
    val regionalOnly: Boolean = false,
    val fewerTransfers: Boolean = false,
    /** Public transport: say how sure the arrival is. */
    val chances: Boolean = false,
    val routeOptions: RouteOptions = RouteOptions(),
    /** For local estimates only. An electric range takes precedence. */
    val carFuel: CarFuel = CarFuel.PETROL,
    /** The user's own cars and other vehicles. */
    val vehicles: List<OwnVehicle> = emptyList(),
    /** What the user pays for a litre or a kWh, for the cost of a trip. */
    val tripPrices: TripPrices = TripPrices(),
    /** Drive the route at a desk: navigation with a simulated position instead of GPS. */
    val simulate: Boolean = false,
    /**
     * Navigation by the rules shared with the web app (engine/crates/owm-core/src/nav) instead of the
     * app's own, from the next trip on: a switch of debug builds, until the old ones go.
     */
    val sharedNavigationRules: Boolean = false,
    /** Follow the position from above with north at the top during guidance. */
    val navigationNorthUp: Boolean = false,
    /** Maps and routes from the regions on the phone, also while there is a connection. */
    val offline: Boolean = false,
    /** Region downloads and updates, automatic ones too. Areas around routes have their own consent prompt. */
    val regionWifiOnly: Boolean = true,
    /** Background updates of installed regions, opted into on this phone for this server. */
    val autoUpdateRegions: Boolean = false,
    /** Last map view, to open where the user left off: lon, lat, zoom. */
    val camera: Triple<Double, Double, Double>? = null,
    /** Where the car was parked (by hand, or the last car trip that arrived), until forgotten. */
    val parked: ParkedCar? = null,
    val rememberRecent: Boolean = true,
    /** Record a timeline of where the phone was, on this phone only (off until switched on). */
    val timeline: Boolean = false,
    /** Keep each navigation by GPS, to compare it with what was planned (on this phone only). */
    val recordDrives: Boolean = false,
    /** Name in this phone's speech engine. Null lets the app choose an offline voice. */
    val guidanceVoice: String? = null,
    /** Ask about once a day whether a newer app is out (only builds with an update check: `AppUpdater`). */
    val updateCheck: Boolean = true,
) {
    /** The chosen one of [vehicles]; null: any of a kind. */
    val vehicle: OwnVehicle? get() = vehicles.chosen(routeOptions, carFuel)

    /** The options a route is asked for with, including the two settings stored separately. */
    val routing: RouteOptions get() = routeOptions.copy(wheelchair = wheelchair, regionalOnly = regionalOnly)

    val unmutedMode: VoiceMode get() = if (alertsOnly) VoiceMode.ALERTS_ONLY else VoiceMode.FULL
    val voiceMode: VoiceMode get() = if (voiceMuted) VoiceMode.MUTED else unmutedMode
}

/**
 * A server address as the app uses it: scheme and host (and an optional port and path prefix),
 * no trailing slash. Null if it can't be one. Plain http only to this device or a private
 * network (a home server); anything else must be https.
 */
fun normalizeServerUrl(input: String): String? {
    var text = input.trim()
    if (text.isEmpty()) return null
    if (!text.contains("://")) {
        // "192.168.1.20:8080" typed without a scheme: a home server rarely has a certificate
        val host = text.substringBefore('/').substringBefore(':').lowercase()
        text = (if (isLocalHost(host)) "http://" else "https://") + text
    }
    val uri = runCatching { java.net.URI(text) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase() ?: return null
    val host = uri.host?.lowercase() ?: return null
    if (scheme != "https" && scheme != "http") return null
    if (uri.userInfo != null || uri.query != null || uri.fragment != null) return null
    if (scheme == "http" && !isLocalHost(host)) return null
    val port = if (uri.port >= 0) ":${uri.port}" else ""
    // the path as written: an escaped character stays escaped
    return "$scheme://$host$port${uri.rawPath.orEmpty().trimEnd('/')}"
}

/**
 * Whether the server is in the local network (a home server by its private address or a
 * `.local`/`.lan` name), not on this device. From Android 17 such connections need the
 * "devices in your network" permission (ACCESS_LOCAL_NETWORK); loopback does not.
 */
fun isLanServer(serverUrl: String): Boolean {
    val host = runCatching { java.net.URI(serverUrl).host }.getOrNull()?.lowercase() ?: return false
    if (host == "localhost" || host.startsWith("127.")) return false
    return isLocalHost(host)
}

/** Whether an address is in a local network: private, link-local or IPv6's fc00::/7. */
fun isLanAddress(address: java.net.InetAddress): Boolean {
    if (address.isLoopbackAddress) return false
    if (address.isSiteLocalAddress || address.isLinkLocalAddress) return true
    val bytes = address.address
    return bytes.size == 16 && (bytes[0].toInt() and 0xfe) == 0xfc
}

/**
 * [isLanServer], and also true for a name that only its lookup shows to be at home
 * (`https://maps.example.org` answered with 192.168.1.5 by the home router). Looks the name
 * up, so not for the main thread.
 */
fun resolvesToLan(serverUrl: String): Boolean {
    if (isLanServer(serverUrl)) return true
    val host = runCatching { java.net.URI(serverUrl).host }.getOrNull() ?: return false
    return runCatching { java.net.InetAddress.getAllByName(host).any(::isLanAddress) }.getOrDefault(false)
}

private fun isLocalHost(host: String): Boolean {
    if (host == "localhost" || host.endsWith(".local") || host.endsWith(".lan")) return true
    val p = host.split('.').map { it.toIntOrNull() ?: return false }
    if (p.size != 4 || p.any { it !in 0..255 }) return false
    return p[0] == 10 || p[0] == 127 || (p[0] == 192 && p[1] == 168) || (p[0] == 172 && p[1] in 16..31)
}

/** The user's choices, on this device only (ADR 0004: no accounts). */
class Settings(context: Context) {
    companion object {
        private fun local(context: Context) = context.getSharedPreferences("device", Context.MODE_PRIVATE)

        /** The timeline is switched on, read without the rest of the app (the boot receiver). */
        fun timelineOn(context: Context): Boolean = local(context).getBoolean("timeline", false)

        private fun store(context: Context) = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

        private fun parkedIn(store: SharedPreferences): ParkedCar? =
            store.getString("parked", null)?.let { runCatching { Json.decodeFromString<ParkedCar>(it) }.getOrNull() }

        /** The parked car, read without the rest of the app (the reminder's receiver). */
        fun parkedOn(context: Context): ParkedCar? = parkedIn(store(context))
    }

    private val store: SharedPreferences = store(context)

    /**
     * What belongs to this phone alone: not in the device-to-device transfer that takes
     * `settings.xml` along (data_extraction_rules.xml). The timeline is switched on per phone,
     * after its dialog there.
     */
    private val local: SharedPreferences = local(context)
    private val _prefs = MutableStateFlow(read())
    val prefs: StateFlow<Prefs> = _prefs.asStateFlow()

    val serverUrl: String get() = _prefs.value.serverUrl

    private fun read(): Prefs {
        val modes = store.getStringSet("preferredModes", null).orEmpty()
        val options = store.getString("routeOptions", null)
            ?.let { runCatching { Json.decodeFromString<RouteOptions>(it) }.getOrNull() }
        val camera = store.getString("camera", null)?.split(',')?.mapNotNull { it.toDoubleOrNull() }
            ?.takeIf { it.size == 3 }?.let { Triple(it[0], it[1], it[2]) }
        val server = store.getString("serverUrl", null)?.let(::normalizeServerUrl)
            // the build's default goes through the same check as what the user types
            ?: normalizeServerUrl(BuildConfig.DEFAULT_SERVER_URL).orEmpty()
        return Prefs(
            serverUrl = server,
            autoUpdateRegions = local.getString("regionUpdateServer", null) == server,
            theme = enumOr(store.getString("theme", null), ThemeChoice.SYSTEM),
            accent = enumOr(store.getString("accent", null), Accent.GREEN),
            deviceColors = store.getBoolean("deviceColors", false),
            baseLayer = enumOr(store.getString("baseLayer", null), BaseLayer.MAP),
            showTraffic = store.getBoolean("showTraffic", true),
            alwaysShowScale = store.getBoolean("alwaysShowScale", false),
            radar = store.getBoolean("radar", false),
            layers = store.getString("mapLayers", null)?.let { runCatching { Json.decodeFromString<MapLayers>(it) }.getOrNull() }?.checked() ?: MapLayers(),
            foldedLegends = store.getStringSet("foldedLegends", null).orEmpty().toSet(),
            voiceMuted = store.getBoolean("voiceMuted", false),
            alertsOnly = store.getBoolean("alertsOnly", false),
            distanceUnits = enumOr(store.getString("distanceUnits", null), DistanceUnits.KILOMETRES),
            mode = enumOr(store.getString("mode", null), TravelMode.CAR),
            transit = store.getBoolean("transit", false),
            preferredModes = VehicleKind.entries.filterTo(mutableSetOf()) { it.name in modes },
            wheelchair = store.getBoolean("wheelchair", false),
            regionalOnly = store.getBoolean("regionalOnly", false),
            fewerTransfers = store.getBoolean("fewerTransfers", false),
            chances = store.getBoolean("chances", false),
            routeOptions = options ?: RouteOptions(),
            carFuel = enumOr(store.getString("carFuel", null), CarFuel.PETROL),
            vehicles = store.getString("vehicles", null)
                ?.let { runCatching { Json.decodeFromString<List<OwnVehicle>>(it) }.getOrNull() }.orEmpty(),
            tripPrices = store.getString("tripPrices", null)
                ?.let { runCatching { lenientJson.decodeFromString<TripPrices>(it) }.getOrNull() } ?: TripPrices(),
            simulate = store.getBoolean("simulate", false),
            sharedNavigationRules = store.getBoolean("sharedNavigationRules", false),
            navigationNorthUp = store.getBoolean("navigationNorthUp", false),
            offline = store.getBoolean("offline", false),
            regionWifiOnly = store.getBoolean("regionWifiOnly", true),
            camera = camera,
            parked = parkedIn(store),
            rememberRecent = store.getBoolean("rememberRecent", true),
            timeline = local.getBoolean("timeline", false),
            recordDrives = local.getBoolean("recordDrives", false),
            guidanceVoice = local.getString("guidanceVoice", null),
            updateCheck = local.getBoolean("updateCheck", true),
        )
    }

    private inline fun <reified T : Enum<T>> enumOr(name: String?, fallback: T): T =
        enumValues<T>().firstOrNull { it.name == name } ?: fallback

    fun update(change: (Prefs) -> Prefs) {
        val before = _prefs.getAndUpdate { old ->
            val next = change(old)
            if (next.serverUrl == old.serverUrl) next else next.copy(autoUpdateRegions = false)
        }
        val p = _prefs.value
        if (before == p) return
        // The camera is persisted at every idle, including when following a drive. Avoid
        // serializing map layers, route options and the parked car on that path.
        if (before.camera != p.camera && before.copy(camera = p.camera) == p) {
            store.edit { putString("camera", p.cameraText()) }
            return
        }
        store.edit {
            putString("serverUrl", p.serverUrl)
            putString("theme", p.theme.name)
            putString("accent", p.accent.name)
            putBoolean("deviceColors", p.deviceColors)
            putString("baseLayer", p.baseLayer.name)
            putBoolean("showTraffic", p.showTraffic)
            putBoolean("alwaysShowScale", p.alwaysShowScale)
            putBoolean("radar", p.radar)
            putString("mapLayers", Json.encodeToString(p.layers))
            putStringSet("foldedLegends", p.foldedLegends)
            putBoolean("voiceMuted", p.voiceMuted)
            putBoolean("alertsOnly", p.alertsOnly)
            putString("distanceUnits", p.distanceUnits.name)
            putString("mode", p.mode.name)
            putBoolean("transit", p.transit)
            putStringSet("preferredModes", p.preferredModes.map { it.name }.toSet())
            putBoolean("wheelchair", p.wheelchair)
            putBoolean("regionalOnly", p.regionalOnly)
            putBoolean("fewerTransfers", p.fewerTransfers)
            putBoolean("chances", p.chances)
            putString("routeOptions", Json.encodeToString(p.routeOptions))
            putString("carFuel", p.carFuel.name)
            putString("vehicles", Json.encodeToString(p.vehicles))
            putString("tripPrices", Json.encodeToString(p.tripPrices))
            putBoolean("simulate", p.simulate)
            putBoolean("sharedNavigationRules", p.sharedNavigationRules)
            putBoolean("navigationNorthUp", p.navigationNorthUp)
            putBoolean("offline", p.offline)
            putBoolean("regionWifiOnly", p.regionWifiOnly)
            putString("camera", p.cameraText())
            putString("parked", p.parked?.let { Json.encodeToString(it) })
            putBoolean("rememberRecent", p.rememberRecent)
        }
        local.edit {
            putBoolean("timeline", p.timeline)
            putBoolean("recordDrives", p.recordDrives)
            putString("guidanceVoice", p.guidanceVoice)
            putString("regionUpdateServer", p.serverUrl.takeIf { p.autoUpdateRegions })
            putBoolean("updateCheck", p.updateCheck)
        }
    }

    private fun Prefs.cameraText() = camera?.let { "${it.first},${it.second},${it.third}" }

    /**
     * The regions the map has offered for download (#136), on this phone: each is offered once,
     * not every time the app opens.
     */
    fun offlineOffersShown(): Set<String> = local.getStringSet("offlineOffersShown", null).orEmpty().toSet()

    fun offlineOfferShown(id: String) {
        val shown = offlineOffersShown()
        if (id !in shown) local.edit { putStringSet("offlineOffersShown", shown + id) }
    }
}
