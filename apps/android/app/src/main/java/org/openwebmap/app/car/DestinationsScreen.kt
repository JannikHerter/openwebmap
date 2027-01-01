package org.openwebmap.app.car

import android.text.SpannableString
import android.text.Spanned
import androidx.annotation.DrawableRes
import androidx.car.app.Screen
import androidx.car.app.ScreenManager
import androidx.car.app.constraints.ConstraintManager
import androidx.car.app.model.Action
import androidx.car.app.model.DistanceSpan
import androidx.car.app.model.ItemList
import androidx.car.app.model.ListTemplate
import androidx.car.app.model.Row
import androidx.car.app.model.Template
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.location.awaitRecentFix
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.place.isApproximate
import org.openwebmap.app.ui.icon
import org.openwebmap.app.ui.label
import org.openwebmap.app.core.api.tooManyRequests
import org.openwebmap.app.core.text.spokenNames

@Suppress("DEPRECATION") // setTitle, setHeaderAction: their replacement (Header) needs car API 7
internal fun listTemplate(title: String) = ListTemplate.Builder().setTitle(title).setHeaderAction(Action.BACK)

/** A place to drive to: its name (or what the driver calls it), the address under it. */
private fun placeRow(env: CarEnv, place: Place, @DrawableRes icon: Int, title: String = place.name): Row {
    val row = Row.Builder()
        .setTitle(title.forCar().ifEmpty { "?" })
        .setImage(env.carContext.icon(icon))
        .setOnClickListener {
            env.carContext.getCarService(ScreenManager::class.java).push(RoutePreviewScreen(env, RoutePreviewScreen.Target.Known(place)))
        }
    val detail = when {
        isApproximate(place) -> env.carContext.getString(R.string.importRoughAddress)
        title == place.name -> place.address
        else -> listOfNotNull(place.name, place.address).joinToString(", ")
    }
    detail?.let { spokenNames(it, emptyList(), place.country) }?.forCar()?.takeIf { it.isNotEmpty() }?.let { row.addText(it) }
    return row.build()
}

/**
 * Where to go without typing: places near the car by kind, then home and work, the saved
 * places and the latest destinations (all kept by the phone app, on the phone).
 */
class DestinationsScreen(private val env: CarEnv) : Screen(env.carContext) {
    init {
        // a place saved on the phone meanwhile
        lifecycleScope.launch { env.container.places.places.drop(1).collect { invalidate() } }
    }

    override fun onGetTemplate(): Template {
        val places = env.container.places.places.value
        val home = places.saved.firstOrNull { it.label == PlaceLabel.HOME }?.place
        val work = places.saved.firstOrNull { it.label == PlaceLabel.WORK }?.place
        val limit = carContext.contentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_LIST)
        val rows = buildList {
            // first: the host cuts a long list off, and this entry must not be what goes
            add(
                Row.Builder()
                    .setTitle(carContext.getString(R.string.carNearby))
                    .setImage(carContext.icon(R.drawable.ic_pin))
                    .setBrowsable(true)
                    .setOnClickListener { screenManager.push(CategoriesScreen(env)) }
                    .build(),
            )
            home?.let { add(placeRow(env, it, R.drawable.ic_home, carContext.getString(R.string.home))) }
            work?.let { add(placeRow(env, it, R.drawable.ic_work, carContext.getString(R.string.work))) }
            val listed = HashSet(listOfNotNull(home?.id, work?.id))
            // (those the user has a word of their own for first)
            for (saved in places.saved.sortedBy { it.ownLabel == null }.take(limit)) {
                if (listed.add(saved.place.id)) add(placeRow(env, saved.place, R.drawable.ic_star, saved.ownLabel ?: saved.place.name))
            }
            for (recent in places.recent) if (listed.add(recent.id)) add(placeRow(env, recent, R.drawable.ic_history))
        }
        val list = ItemList.Builder()
        rows.take(limit).forEach(list::addItem)
        return listTemplate(carContext.getString(R.string.carDestinations)).setSingleList(list.build()).build()
    }
}

/** What a driver looks for first comes first: a short list is all some hosts show. */
private val CATEGORIES = listOf(
    Category.FUEL, Category.CHARGING, Category.PARKING, Category.RESTAURANT, Category.CAFE, Category.SUPERMARKET,
    Category.TOILETS, Category.HOTEL, Category.PHARMACY, Category.ATM,
)

class CategoriesScreen(private val env: CarEnv) : Screen(env.carContext) {
    override fun onGetTemplate(): Template =
        categoryTemplate(carContext.getString(R.string.carNearby), CATEGORIES) {
            screenManager.push(NearbyScreen(env, it))
        }
}

internal fun Screen.categoryTemplate(title: String, categories: List<Category>, onSelect: (Category) -> Unit): Template {
    val list = ItemList.Builder()
    for (category in categories.take(carContext.contentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_LIST))) {
        list.addItem(
            Row.Builder()
                .setTitle(carContext.getString(category.label))
                .setImage(carContext.icon(category.icon))
                .setBrowsable(true)
                .setOnClickListener { onSelect(category) }
                .build(),
        )
    }
    return listTemplate(title).setSingleList(list.build()).build()
}

/** How far around the car places of a kind are looked for (the search index allows 25 km). */
private const val NEARBY_RADIUS_KM = 15.0

/** Places of one kind around the car, nearest first. */
class NearbyScreen(private val env: CarEnv, private val category: Category) : Screen(env.carContext) {
    private sealed interface State {
        data object Loading : State
        data class Found(val places: List<Place>, val from: LngLat) : State
        data class Failed(val message: Int) : State
    }

    private val server = env.container.settings.serverUrl
    private var state: State = State.Loading
    private var job: Job? = null

    init {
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
            val location = env.container.location
            val enabled = location.isEnabled
            val here = if (!enabled || !location.hasPermission) null
            else location.awaitRecentFix(20_000)?.lngLat
            state = if (here == null) {
                State.Failed(if (enabled) R.string.locationUnavailable else R.string.locationOff)
            } else try {
                val limit = carContext.contentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_LIST)
                val places = env.container.computeForServer(server) {
                    env.container.geocoder.nearby(
                        here, category.osmTags, NEARBY_RADIUS_KM, limit, carChargersOnly = category == Category.CHARGING,
                    )
                }
                State.Found(places, here)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                State.Failed(if (e.tooManyRequests) R.string.tooManyRequests else R.string.searchError)
            }
            invalidate()
        }
        invalidate()
    }

    override fun onGetTemplate(): Template {
        val template = listTemplate(carContext.getString(category.label))
        return when (val s = state) {
            State.Loading -> template.setLoading(true).build()
            is State.Found -> {
                val list = ItemList.Builder().setNoItemsMessage(carContext.getString(R.string.carNothingNearby))
                for (place in s.places) list.addItem(row(place, s.from))
                template.setSingleList(list.build()).build()
            }
            // what went wrong, as a row that tries again: the same template, whatever the host's version
            is State.Failed -> template.setSingleList(retry(s.message)).build()
        }
    }

    private fun retry(message: Int) = ItemList.Builder().addItem(
        Row.Builder()
            .setTitle(carContext.getString(R.string.tryAgain))
            .addText(carContext.getString(message))
            .setImage(carContext.icon(R.drawable.ic_warning))
            .setOnClickListener(::load)
            .build(),
    ).build()

    private fun row(place: Place, from: LngLat): Row {
        // the distance as the crow flies, written by the host; the address after it
        val address = place.address?.let { spokenNames(it, emptyList(), place.country) }?.forCar().orEmpty()
        val detail = SpannableString(if (address.isEmpty()) " " else "  ·  $address")
        detail.setSpan(DistanceSpan.create(carDistance(distanceM(from, place.lngLat), env.distanceUnits)), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        return Row.Builder()
            .setTitle(place.name.forCar().ifEmpty { "?" })
            .addText(detail)
            .setOnClickListener {
                // The host can still deliver a tap from the list we just closed.
                if (server == env.container.settings.serverUrl) {
                    screenManager.push(RoutePreviewScreen(env, RoutePreviewScreen.Target.Known(place)))
                }
            }
            .build()
    }
}
