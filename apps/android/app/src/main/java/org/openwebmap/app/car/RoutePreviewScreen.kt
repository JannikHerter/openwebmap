package org.openwebmap.app.car

import androidx.car.app.Screen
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
        /** `from`: where the routes were asked from (the car's position, maybe beside the road). */
        data class Ready(val routes: List<Route>, val options: RouteOptions, val from: LngLat) : State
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
        val options = container.settings.prefs.value.routeOptions
        return try {
            val limit = min(3, carContext.contentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_ROUTE_LIST))
            val found = container.router.routes(listOf(here, to.lngLat), TravelMode.CAR, options)
            // waited for (one more round trip): rows added later would count as another step of
            // the task, of which hosts allow only a few
            val more = if (found.size < limit) container.router.moreAlternatives(found, listOf(here, to.lngLat), options) else emptyList()
            val routes = (found + more).take(limit)
            if (routes.isEmpty()) return State.Failed(Problem.NO_ROUTE)
            env.map.showPreview(routes, 0, to)
            State.Ready(routes, options, here)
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
            waypoints = listOf(env.myLocation(s.from), to),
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
                s.routes.forEachIndexed { i, route -> list.addItem(row(route, i)) }
                template.setItemList(list.build())
                template.setNavigateAction(
                    Action.Builder().setTitle(carContext.getString(R.string.start)).setOnClickListener(::start).build(),
                )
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

    private fun row(route: Route, index: Int): Row {
        val row = Row.Builder().setTitle(durationAndDistance(route.timeS, route.lengthM))
        val notes = buildList {
            // computed on the phone, and closed at this hour (which takes the second line):
            // both said, this one first (a line is cut at its end: long road names go)
            if (route.timeRestricted && route.onPhone) add(carContext.getString(R.string.routeOnPhone))
            if (route.via.isNotEmpty()) add("${carContext.getString(R.string.viaRoads)} ${route.via.joinToString(", ")}")
            if (route.hasToll) add(carContext.getString(R.string.routeHasToll))
            if (route.hasFerry) add(carContext.getString(R.string.routeHasFerry))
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
