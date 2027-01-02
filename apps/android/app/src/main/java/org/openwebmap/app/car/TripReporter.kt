package org.openwebmap.app.car

import android.os.SystemClock
import android.util.Log
import androidx.car.app.HostException
import androidx.car.app.navigation.NavigationManager
import androidx.car.app.navigation.NavigationManagerCallback
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.Simulation

/**
 * Tells the car's host about the trip: that we are navigating (so it gives us the guidance
 * audio and ends another app's trip), and what comes next, for the instrument cluster and the
 * head-up display. The trip itself is the one session shared with the phone: one started or
 * ended there is reported just the same.
 */
class TripReporter(private val env: CarEnv) {
    private val manager = env.carContext.getCarService(NavigationManager::class.java)
    private val navigation = env.container.navigation

    /** The host has been told that we navigate. */
    private var started = false

    /** The session is over: nothing from the host counts any more. */
    private var detached = false

    fun attach(lifecycle: Lifecycle) {
        manager.setNavigationManagerCallback(
            object : NavigationManagerCallback {
                // another app took over navigation, or the driver ended ours by voice
                override fun onStopNavigation() {
                    // the library also says this when the car disconnects: no reason to end the trip
                    if (detached || env.drive == null) return
                    started = false
                    navigation.stop()
                }

                override fun onAutoDriveEnabled() {
                    env.autoDrive = true
                    val trip = env.drive ?: return
                    // the trip under way goes on as a simulated one, from its start
                    if (!trip.simulated && !trip.arrived) {
                        navigation.start(
                            trip.route, trip.waypoints, trip.options,
                            simulation = Simulation(speedup = env.container.simulationSpeedup),
                            phonePlan = navigation.phonePlan,
                        )
                    }
                }
            },
        )
        val scope = lifecycle.coroutineScope
        // Arrived counts as ended for the host (it may hand navigation to another app then);
        // our screen keeps showing the arrival until the driver closes it.
        scope.launch { env.drives.collect { sync(it != null && !it.arrived) } }
        scope.launch {
            var sent: NavState? = null
            var sentAt = 0L
            env.drives.collect { emitted ->
                if (emitted == null || emitted === sent) return@collect
                // News goes out at once (another step, another route, arrived); the metres
                // counting down no more than once a second: the cluster needs no more.
                val wait = sentAt + 1_000 - SystemClock.elapsedRealtime()
                if (wait > 0 && sent?.let { sameStep(it, emitted) } == true) delay(wait)
                // the newest, which may be a later one than woke us
                val state = env.drive ?: return@collect
                sent = state
                sentAt = SystemClock.elapsedRealtime()
                update(state)
            }
        }
        lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onDestroy(owner: LifecycleOwner) {
                    // the car is gone; the trip goes on on the phone
                    detached = true
                    try {
                        sync(navigating = false)
                    } catch (e: HostException) {
                        // the host went first (a cable pulled): nobody left to tell
                        Log.w("OpenWebMap", "car: host gone before the end of navigation was reported", e)
                    }
                    manager.clearNavigationManagerCallback()
                }
            },
        )
    }

    private fun sameStep(a: NavState, b: NavState) = a.route === b.route && a.status == b.status &&
        a.arrived == b.arrived && a.progress?.nextIndex == b.progress?.nextIndex

    private fun sync(navigating: Boolean) {
        if (navigating == started) return
        started = navigating
        if (navigating) manager.navigationStarted() else manager.navigationEnded()
    }

    private fun update(state: NavState) {
        // arrived: navigation has ended for the host, and it takes no trip without one running
        if (state.arrived) return
        sync(navigating = true)
        manager.updateTrip(carTrip(env.carContext, state, env.container.strings.language, env.distanceUnits))
    }
}
