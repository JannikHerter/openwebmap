package org.openwebmap.app.car

import androidx.car.app.CarToast
import androidx.car.app.Screen
import androidx.car.app.constraints.ConstraintManager
import androidx.car.app.model.Action
import androidx.car.app.model.ItemList
import androidx.car.app.model.ListTemplate
import androidx.car.app.model.Row
import androidx.car.app.model.Template
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.core.api.AlongPlace
import org.openwebmap.app.core.api.AlongQuery
import org.openwebmap.app.core.api.searchNextAlongRoute
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.text.distanceReading
import org.openwebmap.app.core.text.formatDistance
import org.openwebmap.app.ui.CHARGING_SOURCES
import org.openwebmap.app.ui.alongCategories
import org.openwebmap.app.ui.icon
import org.openwebmap.app.ui.label
import org.openwebmap.app.core.api.tooManyRequests

/** The navigation screen's marker: the screens of a stop along the route go back to it. */
const val NAVIGATION_MARKER = "navigation"

@Suppress("DEPRECATION") // setTitle, setHeaderAction: their replacement (Header) needs car API 7
private fun alongTemplate(title: String) = ListTemplate.Builder().setTitle(title).setHeaderAction(Action.BACK)

/**
 * "Along the route" during a trip: a kind of place, then the places of that kind ahead on the
 * route; the one picked becomes the next stop (the phone's directions panel has the same search
 * before a trip). Both screens leave with the trip.
 */
class AlongRouteScreen(private val env: CarEnv) : Screen(env.carContext) {
    init {
        lifecycleScope.launch { env.drives.collect { if (it == null) finish() } }
    }

    override fun onGetTemplate(): Template {
        val list = ItemList.Builder()
        for (category in alongCategories(TravelMode.CAR).take(carContext.contentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_LIST))) {
            list.addItem(
                Row.Builder()
                    .setTitle(carContext.getString(category.label))
                    .setImage(carContext.icon(category.icon))
                    .setBrowsable(true)
                    .setOnClickListener { screenManager.push(AlongPlacesScreen(env, category)) }
                    .build(),
            )
        }
        return alongTemplate(carContext.getString(R.string.alongRoute)).setSingleList(list.build()).build()
    }
}

/** Places of one kind ahead on the route being driven, in the order they come. */
class AlongPlacesScreen(private val env: CarEnv, private val category: Category) : Screen(env.carContext) {
    private sealed interface State {
        data object Loading : State
        data class Found(val places: List<AlongPlace>, val complete: Boolean) : State
        data class Failed(val message: Int) : State

        /** The stop is being added (a new route on its way). */
        data object Adding : State
    }

    private val navigation = env.container.navigation
    private val searched = env.drive?.route
    private data class Position(val alongM: Double, val live: Boolean, val canAdd: Boolean)
    private var position = Position(0.0, live = false, canAdd = false)
    private var state: State = State.Loading
    private var job: Job? = null

    init {
        lifecycleScope.launch {
            env.drives.collect { nav ->
                // Back to the categories on a new route. Adding a stop takes us back to guidance itself.
                if (nav == null || nav.arrived || (nav.route !== searched && state != State.Adding)) {
                    finish()
                    return@collect
                }
                val previous = position
                position = currentPosition()
                val results = state as? State.Found ?: return@collect
                if (position == previous || results.places.isEmpty()) return@collect
                if (position.canAdd != previous.canAdd || position.live != previous.live ||
                    results.places.any { it.distanceAt(position.alongM) != it.distanceAt(previous.alongM) }
                ) invalidate()
            }
        }
        onServerChanged(env.container) {
            job?.cancel()
            finish()
        }
        load()
    }

    // A car park can be beside the route. The router can still add a stop from there.
    // Keep the last progress to rule out passed stops, but don't show it as a live distance.
    private fun currentPosition(): Position {
        val nav = env.drive?.takeIf { it.route === searched && !it.arrived } ?: return position.copy(live = false, canAdd = false)
        val at = nav.progress?.takeIf { it.onRoute }?.snap?.alongM
        val canAdd = nav.status == RouteStatus.READY && nav.position != null
        return Position(at ?: position.alongM, canAdd && at != null && nav.gps == null, canAdd)
    }

    // Only invalidate when the rounded distance of a visible row changes, including passing it.
    private fun AlongPlace.distanceAt(at: Double) =
        if (alongM < at) null else distanceReading(alongM - at, env.distanceUnits)

    private fun load() {
        job?.cancel()
        state = State.Loading
        job = lifecycleScope.launch {
            val route = searched ?: return@launch
            val carAlongM = currentPosition().alongM
            state = try {
                // only what is still ahead: a fuel station passed is no stop to add
                val enough = carContext.contentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_LIST)
                val ahead = env.container.computeForServer(env.container.settings.serverUrl) {
                    searchNextAlongRoute(
                        env.container.geocoder, route.shape, AlongQuery(category.osmTags), aheadOfM = carAlongM,
                        enough = enough, carChargersOnly = category == Category.CHARGING,
                        charging = env.container.alongCharging(carContext.getString(R.string.charging)),
                    )
                }
                State.Found(ahead.places.take(enough), ahead.complete)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                State.Failed(if (e.tooManyRequests) R.string.tooManyRequests else R.string.searchError)
            }
            invalidate()
        }
        invalidate()
    }

    private fun add(found: AlongPlace) {
        // A tap on an older template can arrive after the host was sent the update.
        val at = currentPosition()
        if (state !is State.Found || !at.canAdd || found.alongM < at.alongM) return
        state = State.Adding
        invalidate()
        lifecycleScope.launch {
            if (navigation.addStop(found.place, found.alongM, searched)) {
                screenManager.popTo(NAVIGATION_MARKER)
            } else {
                CarToast.makeText(carContext, R.string.noRoute, CarToast.LENGTH_LONG).show()
                if (env.drive?.route === searched) load() else finish()
            }
        }
    }

    override fun onGetTemplate(): Template {
        val template = alongTemplate(carContext.getString(category.label))
        when (val s = state) {
            State.Loading, State.Adding -> template.setLoading(true)
            is State.Failed -> template.setSingleList(ItemList.Builder().setNoItemsMessage(carContext.getString(s.message)).build())
            is State.Found -> {
                val list = ItemList.Builder().setNoItemsMessage(carContext.getString(if (s.complete) R.string.nothingAlong else R.string.alongPartial))
                // ListTemplate refreshes must keep the same rows and titles. A passed place stays
                // where it was, with a new second line and no action.
                val at = currentPosition()
                for (found in s.places) {
                    val row = Row.Builder()
                        .setTitle(found.place.name.forCar().ifEmpty { "?" })
                        .setImage(carContext.icon(category.icon))
                    val passed = found.alongM < at.alongM
                    if (!passed && at.canAdd) row.setOnClickListener { add(found) }
                    val where = when {
                        passed -> carContext.getString(R.string.alongPassed)
                        !at.live -> carContext.getString(R.string.alongDistanceUnavailable)
                        else -> buildString {
                            append(carContext.getString(R.string.alongAt, formatDistance(found.alongM - at.alongM, env.locale, env.distanceUnits)))
                            if (found.offRouteM > 150) append(" · ").append(carContext.getString(R.string.offRoute, formatDistance(found.offRouteM, env.locale, env.distanceUnits)))
                        }
                    }
                    row.addText(where)
                    found.charging?.let { loc ->
                        // Auto rows take plain text, with space for one more line.
                        row.addText(listOfNotNull(loc.publisher?.forCar(), CHARGING_SOURCES[loc.source] ?: loc.source.forCar()).joinToString(", "))
                    }
                    list.addItem(row.build())
                }
                template.setSingleList(list.build())
            }
        }
        return template.build()
    }
}
