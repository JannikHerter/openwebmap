package org.openwebmap.app.car

import androidx.car.app.AppManager
import androidx.car.app.CarContext
import androidx.car.app.CarToast
import androidx.car.app.Screen
import androidx.car.app.model.Action
import androidx.car.app.model.ActionStrip
import androidx.car.app.model.Alert
import androidx.car.app.model.AlertCallback
import androidx.car.app.model.CarColor
import androidx.car.app.model.CarIcon
import androidx.car.app.model.CarText
import androidx.car.app.model.Template
import androidx.car.app.navigation.model.MessageInfo
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.car.app.navigation.model.RoutingInfo
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.nav.GpsProblem
import org.openwebmap.app.core.nav.NavNotice
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.nav.Side
import org.openwebmap.app.core.nav.TurnShown
import org.openwebmap.app.core.text.eventTitle
import org.openwebmap.app.core.text.formatDistance
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withOneLanguage
import org.openwebmap.app.ui.routeStatusText
import org.openwebmap.app.ui.voiceIcon
import kotlin.math.roundToInt

/** The phone's dark green banner: readable in daylight and at night. */
private val BANNER = CarColor.createCustom(0xFF14532D.toInt(), 0xFF14532D.toInt())

/** Trip texts and alerts (a line on the arrival card, a notice over the map) came with car API 5. */
private const val API_NOTICES = 5
private const val NOTICE_ALERT_ID = 1
private const val FIRST_QUESTION_ALERT_ID = 2
private const val NOTICE_ALERT_MS = 10_000L

/** With a choice in it: also time to hear what is said, and to decide. */
private const val CHOICE_ALERT_MS = 20_000L

/** What the trip decided for the driver ("Faster route found: 6 min quicker"), as a short notice over the map. */
fun noticeAlert(carContext: CarContext, notice: NavNotice, onBack: (() -> Unit)? = null): Alert {
    val text = when (notice) {
        is NavNotice.Faster -> carContext.getString(R.string.fasterRoute, (notice.savingS / 60).roundToInt().toString())
        NavNotice.ClosedAhead -> carContext.getString(R.string.closedAhead)
    }
    val alert = Alert.Builder(NOTICE_ALERT_ID, CarText.create(text), if (onBack != null) CHOICE_ALERT_MS else NOTICE_ALERT_MS)
        .setIcon(carContext.icon(R.drawable.ic_directions))
    if (onBack != null) alert.addAction(
        Action.Builder().setTitle(carContext.getString(R.string.backToOldRoute)).setOnClickListener { onBack() }.build(),
    )
    return alert.build()
}

/**
 * "Were you at the bakery?": it stays until the driver answers or closes it (the phone keeps asking).
 * [refused]: the car still shows a list, no alert goes over that.
 */
fun questionAlert(carContext: CarContext, id: Int, stop: Place, refused: () -> Unit, answer: (Boolean) -> Unit): Alert {
    fun action(text: Int, visited: Boolean) =
        Action.Builder().setTitle(carContext.getString(text)).setOnClickListener { answer(visited) }.build()
    return Alert.Builder(
        id,
        CarText.create(carContext.getString(R.string.stopVisited, stop.name.forCar())),
        Alert.DURATION_SHOW_INDEFINITELY.toLong(),
    )
        .addAction(action(R.string.stopVisitedYes, true))
        .addAction(action(R.string.stopVisitedNo, false))
        .setCallback(object : AlertCallback {
            override fun onCancel(reason: Int) {
                if (reason == AlertCallback.REASON_NOT_SUPPORTED) refused()
            }

            override fun onDismiss() = Unit
        })
        .build()
}

/**
 * Turn-by-turn navigation: the maneuver coming up, the arrival, mute and "End". It shows the
 * one trip shared with the phone and leaves when that trip ends, wherever it was ended.
 */
class NavigationScreen(private val env: CarEnv) : Screen(env.carContext) {
    private val navigation = env.container.navigation
    private val strings = env.container.strings

    /** The notice an alert was shown for, so each is shown once. */
    private var alerted: NavNotice? = null

    /** A new one each time it asks: the car ignores an alert whose id it is showing. */
    private var questionId = FIRST_QUESTION_ALERT_ID

    /** The stop the car shows the question about. */
    private var askedAbout: Place? = null

    /** Its alert offers the way back to the old route. */
    private var offersBack = false

    init {
        marker = NAVIGATION_MARKER
        lifecycleScope.launch {
            env.drives.collect { state ->
                if (state == null) {
                    announce(null, back = false)
                    finish()
                } else {
                    // (one alert at a time: the question goes first)
                    announce(state.notice.takeUnless { state.arrived || state.question != null }, back = state.wayBack != null)
                    invalidate()
                }
            }
        }
        // Only while this screen is in front, and again when it comes back: the car drops an alert over
        // a list (a search along the route).
        lifecycleScope.launch {
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                askedAbout = null
                env.drives.collect { ask(it?.question) }
            }
        }
        // what the line beside the arrival says can change while the car stands still
        lifecycleScope.launch { navigation.voiceUnavailable.drop(1).collect { invalidate() } }
        lifecycleScope.launch { navigation.serviceRefused.drop(1).collect { invalidate() } }
    }

    /** "Faster route found": a decision the app took for the driver, said over the map for a moment. */
    private fun announce(notice: NavNotice?, back: Boolean) {
        if (carContext.carAppApiLevel < API_NOTICES) return
        if (notice == alerted && back == offersBack) return
        // past the last place to stay on the old route (or no position for a moment): nothing to choose
        val withdrawn = notice == alerted && !back
        alerted = notice
        offersBack = back
        val app = carContext.getCarService(AppManager::class.java)
        if (notice == null || withdrawn) {
            app.dismissAlert(NOTICE_ALERT_ID)
            return
        }
        app.showAlert(noticeAlert(carContext, notice, if (back) ({ navigation.backToOldRoute() }) else null))
    }

    private fun ask(stop: Place?) {
        if (stop == askedAbout || carContext.carAppApiLevel < API_NOTICES) return
        askedAbout = stop
        val app = carContext.getCarService(AppManager::class.java)
        if (questionId > FIRST_QUESTION_ALERT_ID) app.dismissAlert(questionId)
        if (stop == null) return
        val id = ++questionId
        // Back from a list, the car may not have this screen yet: again with the next position.
        val refused = { if (id == questionId) askedAbout = null }
        app.showAlert(questionAlert(carContext, id, stop, refused) { navigation.answerStop(stop, it) })
    }

    override fun onGetTemplate(): Template {
        val template = NavigationTemplate.Builder().setBackgroundColor(BANNER).setMapActionStrip(mapActionStrip(env))
        // null only for the moment between the end of the trip and this screen leaving
        val state = env.drive ?: return template.setActionStrip(actions(null)).build()
        template.setActionStrip(actions(state))
        val progress = state.progress
        val next = progress?.next
        // without a position that will come, the step on the screen would be a stale one
        val lost = state.gps == GpsProblem.DENIED || state.gps == GpsProblem.UNAVAILABLE
        when {
            state.arrived -> {
                val side = when (state.arrivalSide) {
                    Side.RIGHT -> carContext.getString(R.string.destinationRight)
                    Side.LEFT -> carContext.getString(R.string.destinationLeft)
                    null -> null
                }
                val where = listOfNotNull(state.destination?.name?.forCar()?.takeIf { it.isNotEmpty() }, side)
                val message = state.destinationGapM?.let {
                    carContext.getString(R.string.routeEndsShort, formatDistance(it, env.locale, env.distanceUnits))
                } ?: carContext.getString(R.string.arrived)
                val info = MessageInfo.Builder(message)
                    .setImage(maneuverCarIcon(carContext, state.maneuvers.lastOrNull()?.type ?: 4))
                if (where.isNotEmpty()) info.setText(where.joinToString(" · "))
                template.setNavigationInfo(info.build())
            }
            // the position first: without one no new route is asked for either
            lost -> template.setNavigationInfo(
                MessageInfo.Builder(carContext.getString(R.string.gpsUnavailable))
                    .setText(carContext.getString(if (state.gps == GpsProblem.DENIED) R.string.gpsDenied else R.string.locationOff))
                    .setImage(carContext.icon(R.drawable.ic_warning))
                    .build(),
            )
            // No position for a while (a tunnel): the step and its distance are where the car
            // was. Said, on every host, with the turn of the last position as text (a fork may
            // follow the tunnel before the signal is back); the step returns with the next fix.
            state.gps == GpsProblem.WAITING -> {
                val info = MessageInfo.Builder(carContext.getString(R.string.gpsWaiting)).setImage(carContext.icon(R.drawable.ic_warning))
                if (navigation.serviceRefused.value) {
                    // Android did not let the location service start from the car: positions
                    // will not come by waiting, and the toast that said so is long gone
                    info.setText(carContext.getString(R.string.navServiceRefused).forCar(140))
                } else if (next != null && state.turnShown == TurnShown.LAST_KNOWN) {
                    val turn = tidyInstruction(withOneLanguage(next.instruction, next.streetNames, strings.language), strings.language)
                    info.setText(carContext.getString(R.string.lastKnownTurn, turn).forCar(140))
                }
                template.setNavigationInfo(info.build())
            }
            state.status != RouteStatus.READY -> template.setNavigationInfo(
                message(routeStatusText(state)),
            )
            state.turnShown == TurnShown.LIVE && progress != null && next != null -> {
                val info = RoutingInfo.Builder()
                    .setCurrentStep(carStep(carContext, next, strings.language, state.lanes, state.landmark), carDistance(progress.distanceToNextM, env.distanceUnits))
                val after = progress.after
                if (after != null && showsNextStep(progress)) info.setNextStep(carStep(carContext, after, strings.language))
                template.setNavigationInfo(info.build())
            }
            // a good position beside the route (a car park, a square): where to go
            state.turnShown == TurnShown.TO_ROUTE -> template.setNavigationInfo(message(R.string.toRoute))
            else -> template.setNavigationInfo(message(if (state.gps != null) R.string.gpsWaiting else R.string.locating))
        }
        if (progress != null && !state.arrived) {
            val line = if (carContext.carAppApiLevel >= API_NOTICES) tripLine(state) else null
            template.setDestinationTravelEstimate(
                travelEstimate(
                    progress.remainingM, state.remainingS, env.distanceUnits, line?.first, line?.second, state.destination?.lngLat,
                    arrivesAt = state.arrivesAt(System.currentTimeMillis()),
                ),
            )
        }
        return template.build()
    }

    private fun message(text: Int) = MessageInfo.Builder(carContext.getString(text)).build()

    /**
     * One line next to the arrival time, the most pressing first: no GPS signal (the step
     * shown may be behind us), the traffic report ahead, that this is a simulated drive.
     */
    internal fun tripLineFor(state: NavState): String? = tripLine(state)?.first

    private fun tripLine(state: NavState): Pair<String, CarIcon>? {
        if (state.gps != null) return carContext.getString(R.string.gpsWaiting) to carContext.icon(R.drawable.ic_warning)
        // Android didn't let the location service start from the car: positions may stop
        if (env.container.navigation.serviceRefused.value) {
            return carContext.getString(R.string.navServiceRefused).forCar(110) to carContext.icon(R.drawable.ic_warning)
        }
        restrictionText(state.route)?.let { text ->
            return carContext.getString(text).forCar(110) to carContext.icon(R.drawable.ic_warning)
        }
        if (env.container.navigation.voiceUnavailable.value && !state.muted) {
            return carContext.getString(R.string.noLocalVoiceShort) to carContext.icon(R.drawable.ic_volume_off)
        }
        state.ahead?.let { ahead ->
            val delay = ahead.event.delayMinutes?.takeIf { it > 0 }?.let { " · " + carContext.getString(R.string.delay, it.toString()) }.orEmpty()
            // the title comes from a road authority's feed: plain text, and not all of a long one
            val text = "${eventTitle(ahead.event, strings).forCar(80)}$delay · ${formatDistance(ahead.aheadM, env.locale, env.distanceUnits)}"
            return text to carContext.icon(R.drawable.ic_traffic)
        }
        if (state.simulated) return carContext.getString(R.string.simulation) to carContext.icon(R.drawable.ic_info)
        return null
    }

    private fun actions(state: NavState?): ActionStrip {
        val strip = ActionStrip.Builder()
        // a route over a road closed to cars at this hour (or through a closure): the line
        // beside the arrival needs a newer host and a position, a spoken warning an unmuted
        // trip. This stays, on every host, for as long as that route is driven; tapping it says
        // what it means.
        val restriction = state?.route?.let(::restrictionText)
        if (state != null && !state.arrived && restriction != null) {
            strip.addAction(
                Action.Builder()
                    .setIcon(carContext.icon(R.drawable.ic_warning))
                    .setOnClickListener {
                        CarToast.makeText(carContext, restriction, CarToast.LENGTH_LONG).show()
                    }
                    .build(),
            )
        }
        // fuel, a charger, food on the way: added as the next stop (at most four actions)
        if (state != null && !state.arrived) {
            strip.addAction(
                Action.Builder()
                    .setIcon(carContext.icon(R.drawable.ic_search))
                    .setOnClickListener { screenManager.push(AlongRouteScreen(env)) }
                    .build(),
            )
            strip.addAction(
                Action.Builder()
                    .setIcon(carContext.icon(voiceIcon(state.voiceMode)))
                    .setOnClickListener { if (env.drive != null) navigation.toggleMute() }
                    .build(),
            )
        }
        strip.addAction(
            Action.Builder().setTitle(carContext.getString(R.string.stopNavigation)).setOnClickListener { if (env.drive != null) navigation.stop() }.build(),
        )
        return strip.build()
    }
}
