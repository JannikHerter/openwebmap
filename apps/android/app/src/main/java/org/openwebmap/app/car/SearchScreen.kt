package org.openwebmap.app.car

import android.os.SystemClock
import androidx.car.app.Screen
import androidx.car.app.constraints.ConstraintManager
import androidx.car.app.model.Action
import androidx.car.app.model.ItemList
import androidx.car.app.model.Row
import androidx.car.app.model.SearchTemplate
import androidx.car.app.model.Template
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.core.api.OPTIONAL_DEADLINE_MS
import org.openwebmap.app.core.api.SuggestionKey
import org.openwebmap.app.core.api.SuggestionSession
import org.openwebmap.app.core.api.firstSettlement
import org.openwebmap.app.core.api.stillServes
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.findPlusCode
import org.openwebmap.app.core.text.parseCoordinates
import org.openwebmap.app.core.text.plusCodeSpot
import org.openwebmap.app.data.CarSearchSubmit
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.math.min

/** Search results are asked for around the car as if looking at its town. */
private const val SEARCH_ZOOM = 12.0

/** GPS moves by some metres with every fix, even when parked. A car on the motorway takes over a second for this. */
private const val SAME_PLACE_M = 50.0

/** Search by typing or (the host's keyboard has a microphone) by speaking. */
class SearchScreen(private val env: CarEnv) : Screen(env.carContext) {
    private sealed interface State {
        data object Idle : State
        data object Loading : State
        data class Found(val places: List<Place>) : State
        data object Failed : State
    }

    private var state: State = State.Idle
    private var query = ""
    private var job: Job? = null
    private var suggestions = SuggestionSession(SystemClock::elapsedRealtime)

    /** A lookup while typing. The first submit of its text lets it finish, to show its rows until the fresh ones arrive. */
    private class TypedSearch(val request: SuggestionKey, val job: Job) {
        var previewOnly = false
    }

    private var inFlight: TypedSearch? = null

    private fun cancelSearch() {
        job?.cancel()
        inFlight?.job?.cancel()
        inFlight = null
    }

    init {
        onServerChanged(env.container) {
            cancelSearch()
            suggestions = SuggestionSession(SystemClock::elapsedRealtime)
            // Keep the text so a host echo is ignored. Only a new edit or submit searches again.
            show(State.Idle)
        }
    }

    private val callback = object : SearchTemplate.SearchCallback {
        override fun onSearchTextChanged(searchText: String) = search(searchText, typing = true)
        override fun onSearchSubmitted(searchText: String) = search(searchText, typing = false)
    }

    private fun search(text: String, typing: Boolean) {
        val next = text.take(200)
        // the host repeats the text now and then: nothing new to look for
        if (typing && next == query) return
        val c = env.container
        val server = c.settings.serverUrl
        fun key() = SuggestionKey(
            next, env.currentFix()?.lngLat, SEARCH_ZOOM, c.strings.language, server,
            min(8, carContext.contentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_LIST)),
        )
        // A server failure with a downloaded index can switch the next request to the phone.
        // Keep the normal cancellation and fallback path whenever that is possible.
        fun onlineOnly() = !c.offlineActive && c.offline.installed.value.isEmpty()
        val preview = inFlight?.takeIf {
            !typing && !it.previewOnly && it.request.stillServes(key(), SAME_PLACE_M) && onlineOnly()
        }
        if (preview == null) cancelSearch() else preview.previewOnly = true
        query = next
        if (query.isBlank()) {
            show(State.Idle)
            return
        }
        parseCoordinates(query)?.let { at ->
            show(State.Found(listOf(pinPlace(at))))
            return
        }
        // a plus code: a full one, or a short one near the car, or near the town it names
        // ("9V5P+X3 Amsterdam"), as on the phone
        val plus = findPlusCode(query)
        val town = plus?.near?.takeIf { !plus.full && it.isNotEmpty() }
        if (plus != null && town == null) {
            // near the car, else where the map was last (the phone: the middle of its map)
            val near = env.currentFix()?.lngLat ?: env.container.settings.prefs.value.camera?.let { (lon, lat) -> LngLat(lon, lat) }
            show(State.Found(listOfNotNull(plusCodeSpot(plus.code, near)?.let { pinPlace(it, plus.code) })))
            return
        }
        if (typing) suggestions.cached(next) {
            if (c.offlineActive || c.searchHttp.answersOnPhone()) null else key()
        }?.let {
            show(State.Found(it))
            return
        }
        // Submit always starts a fresh search immediately, with its own full deadlines.
        job = lifecycleScope.launch(if (preview == null) EmptyCoroutineContext else CarSearchSubmit()) {
            if (typing) suggestions.waitForPause(next)
            show(State.Loading)
            val request = key()
            val candidate = if (typing && onlineOnly()) TypedSearch(request, coroutineContext.job) else null
            if (candidate != null) inFlight = candidate
            val deadline = preview?.let {
                launch {
                    // Leave at least half the new deadline free of competing downloads.
                    delay(OPTIONAL_DEADLINE_MS / 2)
                    it.job.cancel()
                }
            }
            show(
                try {
                    val result = c.computeForServer(request.server) { c.geocoder.find(town ?: next, request.center, SEARCH_ZOOM, request.limit) }
                    val found = result.places.take(request.limit)
                    val places = if (plus == null || town == null) found
                    else listOfNotNull(firstSettlement(found)?.let { t -> plusCodeSpot(plus.code, t.lngLat)?.let { pinPlace(it, "${plus.code} ${t.name}") } })
                    if (candidate?.previewOnly == true) {
                        // Only the fresh search can update the cache or report an error.
                        if (!result.complete || result.fromPhone || places.isEmpty()) return@launch
                        if (!onlineOnly() || !request.stillServes(key(), SAME_PLACE_M)) return@launch
                    } else {
                        suggestions.remember(request, result, places)
                    }
                    State.Found(places)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    if (candidate?.previewOnly == true) return@launch
                    State.Failed
                } finally {
                    deadline?.cancel()
                    preview?.job?.cancel()
                    if (inFlight === candidate) inFlight = null
                },
            )
        }
    }

    private fun show(next: State) {
        if (next == state) return
        state = next
        invalidate()
    }

    override fun onGetTemplate(): Template {
        val template = SearchTemplate.Builder(callback)
            .setHeaderAction(Action.BACK)
            .setInitialSearchText(query)
            .setSearchHint(carContext.getString(R.string.searchPlaceholder))
            .setShowKeyboardByDefault(true)
        when (val s = state) {
            State.Idle -> Unit
            // Android Auto 18.1 drops focus and clears the field on setLoading(true).
            // Keep the list in place, replacing stale destinations with a progress message.
            State.Loading -> template.setItemList(
                ItemList.Builder().setNoItemsMessage(carContext.getString(R.string.searching)).build(),
            )
            is State.Found -> {
                val list = ItemList.Builder().setNoItemsMessage(carContext.getString(R.string.noResults))
                for (place in s.places) {
                    val row = Row.Builder()
                        .setTitle(place.name.forCar().ifEmpty { "?" })
                        .setOnClickListener {
                            if (state === s) screenManager.push(RoutePreviewScreen(env, RoutePreviewScreen.Target.Known(place)))
                        }
                    place.address?.forCar()?.takeIf { it.isNotEmpty() }?.let { row.addText(it) }
                    list.addItem(row.build())
                }
                template.setItemList(list.build())
            }
            State.Failed -> template.setItemList(
                ItemList.Builder().setNoItemsMessage(carContext.getString(R.string.searchError)).build(),
            )
        }
        return template.build()
    }
}
