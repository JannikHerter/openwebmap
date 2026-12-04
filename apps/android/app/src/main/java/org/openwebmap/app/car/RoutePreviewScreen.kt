package org.openwebmap.app.car

import androidx.car.app.Screen
import org.openwebmap.app.ui.MAX_STOPS
import org.openwebmap.app.core.api.planChargingStops
import org.openwebmap.app.core.api.EV_USABLE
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
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.location.awaitRecentFix
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.api.RoutingException
import org.openwebmap.app.core.geo.REGION_BOUNDS
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.withRecent
import org.openwebmap.app.core.nav.Simulation
import kotlin.math.min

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

    enum class Problem { NO_POSITION, NO_MATCH, OUTSIDE_REGION, NO_ROUTE, TOO_FAR, ERROR }

    private sealed interface State {
        data object Loading : State
        /**
         * `from`: where the routes were asked from (the car's position, maybe beside the road);
         * `via`: the charging stops on the way, once added; `note`: why none could be added.
         */
        data class Ready(
            val routes: List<Route>,
            val options: RouteOptions,
            val from: LngLat,
            val via: List<Place> = emptyList(),
            val note: Int? = null,
        ) : State
        data class Failed(val problem: Problem) : State
    }

    private val container = env.container
    private var state: State = State.Loading
    private var destination: Place? = (target as? Target.Known)?.place
    private var selected = 0
    private var job: Job? = null

    init {
        lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onDestroy(owner: LifecycleOwner) = env.map.clearPreview()
            },
        )
        load()
    }

    private fun load() {
        job?.cancel()
        state = State.Loading
        selected = 0
        job = lifecycleScope.launch {
            state = find()
            invalidate()
        }
        invalidate()
    }

    private suspend fun find(): State {
        val location = container.location
        // switched off in the system settings: no use waiting for a position
        val here = if (!location.hasPermission || !location.isEnabled) null
        else location.awaitRecentFix(20_000)?.lngLat
        if (here == null) return State.Failed(Problem.NO_POSITION)
        val to = destination ?: try {
            container.geocoder.searchPlaces((target as Target.Query).text, here, 12.0, 1).firstOrNull()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return State.Failed(Problem.ERROR)
        } ?: return State.Failed(Problem.NO_MATCH)
        destination = to
        // the router has no roads beyond the region: say so rather than "too far" (as the phone does)
        if (!REGION_BOUNDS.contains(here) || !REGION_BOUNDS.contains(to.lngLat)) return State.Failed(Problem.OUTSIDE_REGION)
        return routesTo(here, emptyList(), to, container.settings.prefs.value.routing)
    }

    private suspend fun routesTo(here: LngLat, via: List<Place>, to: Place, options: RouteOptions): State {
        return try {
            val limit = min(3, carContext.contentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_ROUTE_LIST))
            val routes = container.router.routes(listOf(here) + via.map { it.lngLat } + to.lngLat, TravelMode.CAR, options).take(limit)
            if (routes.isEmpty()) return State.Failed(Problem.NO_ROUTE)
            env.map.showPreview(routes, 0, to)
            State.Ready(routes, options, here, via)
        } catch (e: RoutingException) {
            State.Failed(
                when {
                    e.tooFar -> Problem.TOO_FAR
                    e.noRoute -> Problem.NO_ROUTE
                    else -> Problem.ERROR
                },
            )
        }
    }

    /** Whether an electric car's range falls short of the route (web: EvStops.tsx). */
    private fun needsCharging(route: Route, options: RouteOptions) =
        options.electric && route.lengthM > options.evRangeKm * 1000 * EV_USABLE

    /**
     * The fast chargers to stop at on the selected route become stops of the trip, as the
     * phone's "Add them to the route" (web: EvStops.tsx, directions/ev.ts).
     */
    private fun addCharging() {
        val s = state as? State.Ready ?: return
        val to = destination ?: return
        val route = s.routes.getOrNull(selected) ?: return
        job?.cancel()
        state = State.Loading
        selected = 0
        job = lifecycleScope.launch {
            val stops = try {
                planChargingStops(container.charging, route.shape, s.options.evRangeKm)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ChargersUnavailableException) {
                state = s.copy(note = R.string.evUnavailable)
                return@launch invalidate()
            } catch (_: Exception) {
                null
            }
            if (stops.isNullOrEmpty() || stops.size > MAX_STOPS) {
                state = s.copy(note = R.string.evNoCharger)
                return@launch invalidate()
            }
            val chargers = stops.map { stop ->
                Place(
                    id = stop.location.id,
                    name = stop.location.name ?: stop.location.operator ?: carContext.getString(R.string.charging),
                    lngLat = stop.location.at,
                    category = "amenity=charging_station",
                    address = stop.location.address,
                )
            }
            state = routesTo(s.from, chargers, to, s.options)
            invalidate()
        }
        invalidate()
    }

    private fun select(index: Int) {
        val s = state as? State.Ready ?: return
        val to = destination ?: return
        if (index !in s.routes.indices) return
        selected = index
        env.map.showPreview(s.routes, index, to)
    }

    /** Starts the trip as the phone's "Start" does, so it is the same trip on both screens. */
    private fun start() {
        val s = state as? State.Ready ?: return
        val to = destination ?: return
        val route = s.routes.getOrNull(selected) ?: return
        container.places.update { it.copy(recent = withRecent(it.recent, to)) }
        container.navigation.start(
            route = route,
            waypoints = listOf(env.myLocation(s.from)) + s.via + to,
            options = s.options,
            // an alternative chosen on purpose is only left for a route that beats the fastest
            fastestTimeS = s.routes.first().timeS.takeIf { selected > 0 },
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
                if (s.via.isEmpty() && s.note == null && s.routes.any { needsCharging(it, s.options) }) {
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
                    Problem.OUTSIDE_REGION -> R.string.outsideRegion
                    Problem.NO_ROUTE -> R.string.noRoute
                    Problem.TOO_FAR -> R.string.carRouteTooFar
                    Problem.ERROR -> R.string.routeError
                }
                template.setItemList(ItemList.Builder().setNoItemsMessage(carContext.getString(message)).build())
                // the template wants its button also when there is nothing to start
                template.setNavigateAction(
                    Action.Builder().setTitle(carContext.getString(R.string.tryAgain)).setOnClickListener(::load).build(),
                )
            }
        }
        return template.build()
    }

    private fun row(route: Route, index: Int, s: State.Ready): Row {
        val row = Row.Builder().setTitle(durationAndDistance(route.timeS, route.lengthM))
        val notes = buildList {
            // computed on the phone, and closed at this hour (which takes the second line):
            // both said, this one first (a line is cut at its end: long road names go)
            if (route.timeRestricted && route.onPhone) add(carContext.getString(R.string.routeOnPhone))
            if (route.via.isNotEmpty()) add("${carContext.getString(R.string.viaRoads)} ${route.via.joinToString(", ")}")
            if (route.hasToll) add(carContext.getString(R.string.routeHasToll))
            if (route.hasFerry) add(carContext.getString(R.string.routeHasFerry))
            // the battery: how many stops to charge at, that it falls short, or why no chargers came
            if (s.via.isNotEmpty()) add(carContext.getString(R.string.evStopsN, s.via.size.toString()))
            else if (needsCharging(route, s.options)) add(carContext.getString(s.note ?: R.string.evNeedsCharging))
            if (isEmpty() && index == 0) add(carContext.getString(R.string.fastest))
        }
        if (notes.isNotEmpty()) row.addText(notes.joinToString(" · ").forCar())
        // a row takes two lines of text: that the road is closed at this hour matters more
        // than the delay
        if (route.timeRestricted) row.addText(carContext.getString(R.string.routeTimeRestricted).forCar(140))
        // computed on the phone: no jams and no closures in it
        else if (route.onPhone) row.addText(carContext.getString(R.string.routeOnPhone).forCar(140))
        else route.trafficDelayS?.let { row.addText(carContext.getString(R.string.trafficDelay, Math.round(it / 60).toString())) }
        return row.build()
    }
}
