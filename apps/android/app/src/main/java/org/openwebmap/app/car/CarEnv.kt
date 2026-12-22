package org.openwebmap.app.car

import android.text.SpannableString
import android.text.Spanned
import androidx.annotation.DrawableRes
import androidx.car.app.CarContext
import androidx.car.app.HostException
import androidx.car.app.Screen
import androidx.car.app.ScreenManager
import androidx.car.app.constraints.ConstraintManager
import androidx.car.app.model.Action
import androidx.car.app.model.ActionStrip
import androidx.car.app.model.CarColor
import androidx.car.app.model.CarIcon
import androidx.car.app.model.Distance
import androidx.car.app.model.DistanceSpan
import androidx.car.app.model.DurationSpan
import androidx.core.graphics.drawable.IconCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import org.openwebmap.app.AppContainer
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.text.DistanceUnit
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.core.text.distanceReading
import org.openwebmap.app.location.anyFix
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt

/** What the screens of one car session share. */
class CarEnv(val carContext: CarContext, val container: AppContainer, val map: CarMap) {
    /**
     * The host asked for a drive without GPS (the Desktop Head Unit's "auto drive", used when
     * testing at a desk): trips started from now on are simulated.
     */
    var autoDrive = false

    // A drive can be replaced directly by a walk or bike ride. Emit null then, just as
    // when a drive ends, and use the same rule for callbacks that read the trip immediately.
    private fun driveOnly(state: NavState?) = state?.takeIf { it.route.mode.motorised }

    // The sign is on the phone only. A limit arriving between fixes mustn't use up a
    // cluster update (TripReporter) or invalidate the car's turn and lane display.
    val drives = container.navigation.state.map(::driveOnly).distinctUntilChangedBy { it?.copy(speedLimit = null) }
    val drive get() = driveOnly(container.navigation.state.value)

    val locale: Locale get() = Locale.forLanguageTag(container.strings.locale)
    val distanceUnits get() = container.strings.distanceUnits

    /** The newest position we have, however old: for search near it. Routes wait for a recent one. */
    fun currentFix(): Fix? = container.location.anyFix()

    /** The start of a trip from where the car is, named like the phone names it. */
    fun myLocation(at: LngLat) =
        Place(id = "my-location", name = container.strings.myLocation, lngLat = at, isMyLocation = true)

    /** The navigation screen on top of the main one, whatever was open (a trip began). */
    fun showNavigation() {
        val screens = carContext.getCarService(ScreenManager::class.java)
        if (screens.top is NavigationScreen) return
        screens.popToRoot()
        screens.push(NavigationScreen(this))
    }
}

/** The phone can change the server while a screen is covered by another one. */
internal fun Screen.onServerChanged(container: AppContainer, reset: () -> Unit) {
    lifecycleScope.launch(start = CoroutineStart.UNDISPATCHED) {
        container.settings.prefs.map { it.serverUrl }.distinctUntilChanged().drop(1).collect { reset() }
    }
}

/** Names and addresses come from the search index or from other apps: bounded before they go to the host. */
private const val MAX_TEXT = 120

fun String.forCar(max: Int = MAX_TEXT): String {
    val oneLine = replace(Regex("\\s+"), " ").trim()
    return if (oneLine.length <= max) oneLine else oneLine.take(max - 1).trimEnd() + "…"
}

/** Our icons are black line drawings: the host colours them for its light or dark theme. */
fun CarContext.icon(@DrawableRes id: Int, tint: CarColor = CarColor.DEFAULT): CarIcon =
    CarIcon.Builder(IconCompat.createWithResource(this, id)).setTint(tint).build()

/**
 * How many rows the host shows in a list of this kind (`ConstraintManager.CONTENT_LIMIT_TYPE_*`):
 * more are cut off or refused. Hosts that can't be asked show at least the library's defaults.
 */
fun CarContext.contentLimit(type: Int): Int {
    val fallback = if (type == ConstraintManager.CONTENT_LIMIT_TYPE_ROUTE_LIST) 3 else 6
    if (carAppApiLevel < 2) return fallback
    return try {
        max(1, getCarService(ConstraintManager::class.java).getContentLimit(type))
    } catch (_: HostException) {
        fallback
    }
}

/** A distance for the host to write in its own way, rounded like `formatDistance` rounds. */
fun carDistance(meters: Double, units: DistanceUnits = DistanceUnits.KILOMETRES): Distance {
    val reading = distanceReading(meters, units)
    val unit = when (reading.unit) {
        DistanceUnit.METRE -> Distance.UNIT_METERS
        DistanceUnit.FOOT -> Distance.UNIT_FEET
        DistanceUnit.KILOMETRE -> if (reading.tenths) Distance.UNIT_KILOMETERS_P1 else Distance.UNIT_KILOMETERS
        DistanceUnit.MILE -> if (reading.tenths) Distance.UNIT_MILES_P1 else Distance.UNIT_MILES
    }
    return Distance.create(reading.value, unit)
}

/** "25 min · 31 km", both written by the host (route rows must carry such spans). */
fun durationAndDistance(seconds: Double, meters: Double, units: DistanceUnits): CharSequence {
    val text = SpannableString("  ·  ")
    text.setSpan(DurationSpan.create(max(60, seconds.roundToInt()).toLong()), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    text.setSpan(DistanceSpan.create(carDistance(meters, units)), 4, 5, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return text
}

/** Coordinates another app sent, or the driver typed: a place without an entry in the index. */
fun pinPlace(at: LngLat, name: String? = null) = Place(
    id = "pin:%.6f,%.6f".format(Locale.ROOT, at.lon, at.lat),
    name = name?.forCar() ?: "%.5f, %.5f".format(Locale.ROOT, at.lat, at.lon),
    lngLat = at,
    // a spot another app named ("Kölner Dom") goes by that name, as on the phone
    isPin = name == null,
)

/**
 * The buttons on the map itself: pan mode (for screens without touch, where the knob then
 * moves the map), zoom, and back to the position. Icons only: the host allows no titles here.
 */
fun mapActionStrip(env: CarEnv): ActionStrip = ActionStrip.Builder()
    .addAction(Action.PAN)
    .addAction(
        Action.Builder().setIcon(env.carContext.icon(R.drawable.ic_plus)).setOnClickListener { env.map.zoomBy(1.0) }.build(),
    )
    .addAction(
        Action.Builder().setIcon(env.carContext.icon(R.drawable.ic_minus)).setOnClickListener { env.map.zoomBy(-1.0) }.build(),
    )
    .addAction(
        Action.Builder().setIcon(env.carContext.icon(R.drawable.ic_locate)).setOnClickListener { env.map.recenter() }.build(),
    )
    .build()
