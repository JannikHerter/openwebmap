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
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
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
        /** `carAlongM`: where the car was on `route` when they were found. */
        data class Found(val places: List<AlongPlace>, val complete: Boolean, val route: Route, val carAlongM: Double) : State
        data class Failed(val message: Int) : State

        /** The stop is being added (a new route on its way). */
        data object Adding : State
    }

    private val navigation = env.container.navigation
    private var state: State = State.Loading
    private var job: Job? = null

    init {
        lifecycleScope.launch { env.drives.collect { if (it == null) finish() } }
        onServerChanged(env.container) {
            job?.cancel()
            finish()
        }
        load()
    }

    private fun load() {
        job?.cancel()
        state = State.Loading
        job = lifecycleScope.launch {
            val nav = env.drive ?: return@launch
            val route = nav.route
            // off the route, its last snap is no "where the car is"
            val carAlongM = nav.progress?.takeIf { it.onRoute }?.snap?.alongM ?: 0.0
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
                State.Found(ahead.places, ahead.complete, route, carAlongM)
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
        // the route the search measured its distances on
        val searched = (state as? State.Found)?.route ?: return
        // passed while the list was open: the list is asked again (without it), not a stop behind
        val now = env.drive
        val carAlongM = now?.progress?.takeIf { it.onRoute }?.snap?.alongM
        if (now?.route === searched && carAlongM != null && found.alongM < carAlongM) {
            load()
            return
        }
        state = State.Adding
        invalidate()
        lifecycleScope.launch {
            if (navigation.addStop(found.place, found.alongM, searched)) {
                screenManager.popTo(NAVIGATION_MARKER)
            } else {
                CarToast.makeText(carContext, R.string.noRoute, CarToast.LENGTH_LONG).show()
                load()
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
                for (found in s.places.take(carContext.contentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_LIST))) {
                    val row = Row.Builder()
                        .setTitle(found.place.name.forCar().ifEmpty { "?" })
                        .setImage(carContext.icon(category.icon))
                        .setOnClickListener { add(found) }
                    val where = buildString {
                        append(carContext.getString(R.string.alongAt, formatDistance(found.alongM - s.carAlongM, env.locale, env.distanceUnits)))
                        if (found.offRouteM > 150) append(" · ").append(carContext.getString(R.string.offRoute, formatDistance(found.offRouteM, env.locale, env.distanceUnits)))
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
