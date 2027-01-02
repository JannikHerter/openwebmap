package org.openwebmap.app.car

import androidx.car.app.Screen
import org.openwebmap.app.core.text.viaNames
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.nav.stopsAlong
import org.openwebmap.app.core.api.coveredBy
import org.openwebmap.app.core.api.tripUse
import org.openwebmap.app.core.api.Use
import org.openwebmap.app.core.api.warmthAlong
import org.openwebmap.app.core.api.alternativeBaselineS
import org.openwebmap.app.core.api.fastestRouteIndex
import org.openwebmap.app.core.api.shortestRouteIndex
import org.openwebmap.app.core.api.Battery
import org.openwebmap.app.core.api.battery
import org.openwebmap.app.core.api.chargePlan
import org.openwebmap.app.core.api.alongOf
import org.openwebmap.app.core.api.ChargingStop
import org.openwebmap.app.ui.MAX_STOPS
import org.openwebmap.app.core.api.planChargingStops
import org.openwebmap.app.core.api.ChargersUnavailableException
import androidx.car.app.model.ActionStrip
import androidx.car.app.constraints.ConstraintManager
import androidx.car.app.model.Action
import androidx.car.app.model.ItemList
import androidx.car.app.model.Row
import androidx.car.app.model.Template
import androidx.car.app.navigation.model.RoutePreviewNavigationTemplate
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.openwebmap.app.R
import org.openwebmap.app.awaitDrawn
import org.openwebmap.app.location.awaitRecentFix
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.api.RoutingException
import org.openwebmap.app.core.geo.OutsideRegion
import org.openwebmap.app.core.geo.countryName
import org.openwebmap.app.core.geo.outsideRegion
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.nav.Simulation
import org.openwebmap.app.core.api.tooManyRequests
import kotlin.math.min

/**
 * How long the preview waits for the alternatives Valhalla didn't give, with the route found:
 * the extra requests take well under a second; a stalled one must not keep the driver waiting.
 */
private const val MORE_ALTERNATIVES_WAIT_MS = 4_000L

/** And for the weather on the way of an electric car: without it 10° are assumed. */
private const val FORECAST_WAIT_MS = 2_000L

/**
 * The ways to a destination from where the car is: up to three routes to choose from, drawn
 * on the map, and "Start". Everything this screen can say is one template (also what went
 * wrong): hosts count a change of template as a step of the task, and allow only a few.
 */
// The template was deprecated for MapWithContentTemplate, which needs car API 7; this one works
// on every host. setTitle, setHeaderAction: their replacement (Header) needs car API 5.
@Suppress("DEPRECATION")
class RoutePreviewScreen(private val env: CarEnv, private val target: Target) : Screen(env.carContext) {
    sealed interface Target {
        data class Known(val place: Place) : Target

        /** Words from another app or the assistant ("navigate to …"): the best match is taken. */
        data class Query(val text: String) : Target
    }

    enum class Problem { NO_POSITION, NO_MATCH, OUTSIDE_REGION, NO_ROUTE, TOO_FAR, TOO_MANY_REQUESTS, ERROR }

    private sealed interface State {
        data object Loading : State
        /**
         * `from`: where the routes were asked from (the car's position, maybe beside the road);
         * `chargers`: the charging stops on the way, once added; `note`: why no (more) could be
         * added to the route `noteFor`; `final`: whether trying again would not help (no
         * charger, no route through them), else the action stays (the server couldn't be reached).
         */
        data class Ready(
            val routes: List<Route>,
            val options: RouteOptions,
            val from: LngLat,
            val chargers: List<ChargingStop>,
            val server: String,
            val charging: List<Charging>,
            val baselines: Map<Int, Double> = emptyMap(),
            val note: Int? = null,
            val noteFor: Route? = null,
            val final: Boolean = true,
        ) : State {
            fun chargingWanted(index: Int) =
                charging.getOrNull(index)?.needsMore == true && !(noteFor === routes[index] && final)
        }
        data class Failed(val problem: Problem, val outside: OutsideRegion? = null) : State
    }

    private val container = env.container
    private var state: State = State.Loading
    private var destination: Place? = (target as? Target.Known)?.place
    private var selected = 0
    private var job: Job? = null
    private var comparison: Job? = null

    init {
        lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onDestroy(owner: LifecycleOwner) = env.map.clearPreview()
            },
        )
        onServerChanged(container) {
            job?.cancel()
            comparison?.cancel()
            env.map.clearPreview()
            // Retry a spoken query from scratch, without reusing the old server's match.
            destination = (target as? Target.Known)?.place
            state = State.Failed(Problem.ERROR)
            invalidate()
        }
        load()
    }

    private fun load() {
        job?.cancel()
        state = State.Loading
        selected = 0
        val server = container.settings.serverUrl
        job = lifecycleScope.launch {
            val result = find(server)
            container.ensureServer(server)
            state = result
            if (result is State.Ready) compareSelected(result)
            invalidate()
        }
        invalidate()
    }

    private suspend fun find(server: String): State {
        val location = container.location
        // switched off in the system settings: no use waiting for a position
        val here = if (!location.hasPermission || !location.isEnabled) null
        else location.awaitRecentFix(20_000)?.lngLat
        if (here == null) return State.Failed(Problem.NO_POSITION)
        val to = destination ?: try {
            container.computeForServer(server) {
                container.geocoder.searchPlaces((target as Target.Query).text, here, 12.0, 1).firstOrNull()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return State.Failed(Problem.ERROR)
        } ?: return State.Failed(Problem.NO_MATCH)
        destination = to
        return routesTo(here, emptyList(), to, container.settings.prefs.value.routing, server)
    }

    private suspend fun routesTo(here: LngLat, chargers: List<ChargingStop>, to: Place, options: RouteOptions, server: String): State {
        return try {
            val limit = min(3, carContext.contentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_ROUTE_LIST))
            val waypoints = listOf(here) + chargers.map { it.location.at } + to.lngLat
            val stops = chargers.map { it.place }
            val previewScope = CoroutineScope(currentCoroutineContext())
            val preview = container.computeForServer(server) {
                // Draw the route while its labels are on the way. Only send the host a single
                // completed list, as adding rows later costs another step of the driver's task.
                val routes = container.router.routes(waypoints, TravelMode.CAR, options, previewScope = previewScope, findMore = {
                    container.ensureServer(server)
                    limit > 1
                }, awaitShown = if (limit > 1) ::awaitDrawn else null, withinMs = MORE_ALTERNATIVES_WAIT_MS, onReady = { ready ->
                    withContext(Dispatchers.Main.immediate) {
                        container.ensureServer(server)
                        val visible = ready.take(limit)
                        if (visible.isNotEmpty()) env.map.showPreview(visible, visible.fastestRouteIndex() ?: 0, to, stops, here)
                    }
                    // Back on the worker, before the router asks for the road names.
                    container.ensureServer(server)
                }).take(limit)
                // Measure each alternative once on the worker. The template, the charging
                // action and Start all use the same leg ends, even after a failed retry.
                val plans = if (options.electric && routes.isNotEmpty()) {
                    // The weather of one is that of all. Without the heights: they take a request
                    // to the router for each route (the phone has them from its chart's).
                    val warmth = withTimeoutOrNull(FORECAST_WAIT_MS) {
                        warmthAlong(routes.first(), System.currentTimeMillis(), container.placeInfo::forecast)
                    }.orEmpty()
                    routes.map { charging(it, tripUse(it, warmth = warmth), chargers, options.battery) }
                } else emptyList()
                State.Ready(routes, options, here, chargers, server, plans)
            }
            if (preview.routes.isEmpty()) return State.Failed(Problem.NO_ROUTE)
            selected = preview.routes.fastestRouteIndex() ?: 0
            env.map.showPreview(preview.routes, selected, to, stops, here)
            preview
        } catch (e: RoutingException) {
            // the router has no roads beyond the region: say so rather than "too far" (as the phone does)
            val outside = if (e.tooFar || e.noRoute) outsideRegion(listOf(here, to.lngLat)) else null
            State.Failed(
                when {
                    outside != null -> Problem.OUTSIDE_REGION
                    e.tooFar -> Problem.TOO_FAR
                    e.noRoute -> Problem.NO_ROUTE
                    e.tooManyRequests -> Problem.TOO_MANY_REQUESTS
                    else -> Problem.ERROR
                },
                outside,
            )
        }
    }

    private val ChargingStop.place: Place
        get() = waypoint(carContext.getString(R.string.charging))

    /** One alternative's charging stops, the minutes to show and start with, and any remaining gap. */
    private class Charging(val use: Use, val stops: List<ChargingStop>, val minutes: List<Int>, val needsMore: Boolean)

    private fun charging(route: Route, use: Use, chargers: List<ChargingStop>, battery: Battery): Charging {
        // The leg ends mark the exact stops. Fall back to the nearest point of the line.
        val stops = if (chargers.isEmpty()) emptyList() else {
            val reached = stopsAlong(route, chargers.size)
            chargers.mapIndexed { i, c ->
                c.copy(alongM = reached?.getOrNull(i) ?: alongOf(route.shape, c.location.at))
            }.sortedBy { it.alongM }
        }
        val minutes = chargePlan(stops, use, battery).minutes
        return Charging(use, stops, minutes, !use.coveredBy(battery, stops.map { it.alongM }))
    }

    /**
     * The fast chargers to stop at on the selected route (or the first one that falls short)
     * become stops of the trip, as the phone's "Add them to the route"; on a route through
     * chargers already, more are planned from the ones there (web: EvStops.tsx, directions/ev.ts).
     */
    private fun addCharging() {
        val s = state as? State.Ready ?: return
        val to = destination ?: return
        val index = selected.takeIf(s::chargingWanted) ?: s.charging.indices.firstOrNull(s::chargingWanted) ?: return
        val route = s.routes[index]
        val kept = selected
        job?.cancel()
        state = State.Loading
        job = lifecycleScope.launch {
            container.ensureServer(s.server)
            val charging = s.charging[index]
            val on = charging.stops
            // nothing changes but the note: the route chosen stays the one Start drives
            // a server that can't be reached now says so, and the action stays to try again
            fun failed(note: Int, final: Boolean = true) {
                if (!isActive || container.settings.serverUrl != s.server) return
                selected = kept
                val restored = s.copy(note = note, noteFor = route, final = final)
                state = restored
                compareSelected(restored)
                invalidate()
            }
            val added = try {
                container.computeForServer(s.server) {
                    planChargingStops(container.charging, route.shape, charging.use, s.options.battery, on.map { it.alongM }, s.server)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ChargersUnavailableException) {
                return@launch failed(R.string.evUnavailable, final = false)
            } catch (_: Exception) {
                null
            }
            if (added.isNullOrEmpty() || on.size + added.size > MAX_STOPS) return@launch failed(R.string.evNoCharger)
            when (val next = routesTo(s.from, (on + added).sortedBy { it.alongM }, to, s.options, s.server)) {
                // no way through those chargers: the routes without them stay (as on the phone)
                // a server that can't be reached is not a missing charger
                is State.Failed -> when (next.problem) {
                    Problem.ERROR -> failed(R.string.routeError, final = false)
                    Problem.TOO_MANY_REQUESTS -> failed(R.string.tooManyRequests, final = false)
                    else -> failed(R.string.evNoCharger)
                }
                else -> {
                    state = next
                    invalidate()
                }
            }
        }
        invalidate()
    }

    private fun select(index: Int) {
        val s = state as? State.Ready ?: return
        val to = destination ?: return
        if (index !in s.routes.indices) return
        selected = index
        env.map.showPreview(s.routes, index, to, s.chargers.map { it.place }, s.from)
        compareSelected(s)
    }

    private fun compareSelected(s: State.Ready) {
        comparison?.cancel()
        val index = selected
        if (index == 0 || index in s.baselines || s.routes.first().baselineTimeS == null) return
        comparison = lifecycleScope.launch {
            val baseline = container.computeForServer(s.server) {
                container.router.alternativeWithoutTrafficS(s.routes, index, s.options)
            } ?: return@launch
            if (state !== s) return@launch
            state = s.copy(baselines = s.baselines + (index to baseline))
            if (s.routes[index].copy(baselineTimeS = baseline).trafficDelayS != null) invalidate()
        }
    }

    /** Starts the trip as the phone's "Start" does, so it is the same trip on both screens. */
    private fun start() {
        val s = state as? State.Ready ?: return
        val to = destination ?: return
        val route = s.routes.getOrNull(selected) ?: return
        container.recordRecent(to)
        val minutes = s.charging.getOrNull(selected)?.minutes.orEmpty()
        val chargers = s.chargers.mapIndexed { i, stop -> stop.waypoint(carContext.getString(R.string.charging), minutes[i]) }
        container.navigation.start(
            route = route,
            waypoints = listOf(env.myLocation(s.from)) + chargers + to,
            options = s.options,
            // an alternative chosen on purpose is only left for a route that beats the fastest
            fastestTimeS = s.routes.alternativeBaselineS(selected),
            simulation = if (env.autoDrive) Simulation(speedup = container.simulationSpeedup) else null,
        )
        env.showNavigation()
    }

    override fun onGetTemplate(): Template {
        val title = destination?.name ?: (target as? Target.Query)?.text.orEmpty()
        val template = RoutePreviewNavigationTemplate.Builder()
            .setHeaderAction(Action.BACK)
            .setTitle(title.forCar().ifEmpty { carContext.getString(R.string.directions) })
        // panning and zooming this template came with car API 4
        if (carContext.carAppApiLevel >= 4) template.setMapActionStrip(mapActionStrip(env))
        when (val s = state) {
            State.Loading -> template.setLoading(true)
            is State.Ready -> {
                val list = ItemList.Builder().setOnSelectedListener(::select).setSelectedIndex(selected)
                s.routes.forEachIndexed { i, route -> list.addItem(row(route, i, s)) }
                template.setItemList(list.build())
                template.setNavigateAction(
                    Action.Builder().setTitle(carContext.getString(R.string.start)).setOnClickListener(::start).build(),
                )
                // too far for the battery and no chargers on the way yet: offer them
                if (s.charging.indices.any(s::chargingWanted)) {
                    template.setActionStrip(
                        ActionStrip.Builder().addAction(
                            Action.Builder().setTitle(carContext.getString(R.string.evStops)).setOnClickListener(::addCharging).build(),
                        ).build(),
                    )
                }
            }
            is State.Failed -> {
                val message = when (s.problem) {
                    Problem.NO_POSITION -> R.string.locationUnavailable
                    Problem.NO_MATCH -> R.string.noResults
                    Problem.OUTSIDE_REGION -> R.string.outsideRoutingArea
                    Problem.NO_ROUTE -> R.string.noRoute
                    Problem.TOO_FAR -> R.string.carRouteTooFar
                    Problem.TOO_MANY_REQUESTS -> R.string.tooManyRequests
                    Problem.ERROR -> R.string.routeError
                }
                val text = s.outside?.country?.let {
                    carContext.getString(R.string.outsideRegion, countryName(it, env.locale))
                } ?: carContext.getString(message)
                template.setItemList(ItemList.Builder().setNoItemsMessage(text).build())
                // the template wants its button also when there is nothing to start
                template.setNavigateAction(
                    Action.Builder().setTitle(carContext.getString(R.string.tryAgain)).setOnClickListener(::load).build(),
                )
            }
        }
        return template.build()
    }

    private fun row(route: Route, index: Int, s: State.Ready): Row {
        // A station list can push Start off a small display. Keep the stops on the map and
        // show their combined time in the trip total, with one short summary underneath.
        val plan = s.charging.getOrNull(index)
        val chargingS = plan?.minutes.orEmpty().sum() * 60.0
        val row = Row.Builder().setTitle(durationAndDistance(route.timeS + chargingS, route.lengthM, env.distanceUnits))
        val compared = s.baselines[index]?.let { route.copy(baselineTimeS = it) } ?: route
        val delay = compared.trafficDelayS?.let { carContext.getString(R.string.trafficDelay, Math.round(it / 60).toString()) }
        val notes = buildList {
            // computed on the phone, and closed at this hour (which takes the second line):
            // both said, this one first (a line is cut at its end: long road names go)
            if (restrictionText(route) != null && route.onPhone) add(carContext.getString(R.string.routeOnPhone))
            // the battery before the roads (the line is cut at its end): how many stops and about
            // how long they take to charge, that the range falls short, or why no chargers came
            if (s.chargers.isNotEmpty()) {
                val count = carContext.getString(R.string.evStopsN, s.chargers.size.toString())
                add("$count (≈ ${formatDuration(chargingS, container.strings)})")
            }
            if (plan?.needsMore == true) add(carContext.getString(s.note.takeIf { s.noteFor === route } ?: R.string.evNeedsCharging))
            // With charging stops the host shows a total including charging time.
            // Keep the summary and traffic delay together, without a driving-time label.
            if (s.chargers.isEmpty() && s.routes.size > 1) {
                if (index == s.routes.fastestRouteIndex()) add(carContext.getString(R.string.fastest))
                if (index == s.routes.shortestRouteIndex()) add(carContext.getString(R.string.shortest))
            }
            if (s.chargers.isEmpty() && route.via.isNotEmpty()) add("${carContext.getString(R.string.viaRoads)} ${viaNames(route)}")
            if (route.hasToll) add(carContext.getString(R.string.routeHasToll))
            if (route.hasFerry) add(carContext.getString(R.string.routeHasFerry))
            if (s.chargers.isNotEmpty() && delay != null) add(delay)
        }
        if (notes.isNotEmpty()) row.addText(notes.joinToString(" · ").forCar())
        // a row takes two lines of text: that the road is closed (at this hour) matters more
        // than the delay
        val restriction = restrictionText(route)
        if (restriction != null) row.addText(carContext.getString(restriction).forCar(140))
        // computed on the phone: no jams and no closures in it
        else if (route.onPhone) row.addText(carContext.getString(R.string.routeOnPhone).forCar(140))
        else if (s.chargers.isEmpty() && delay != null) row.addText(delay)
        return row.build()
    }
}
