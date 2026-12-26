package org.openwebmap.app.ui

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Filter
import org.openwebmap.app.core.model.Note
import org.openwebmap.app.core.model.Lane
import org.openwebmap.app.core.model.ListedKind
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceKind
import org.openwebmap.app.core.model.TravelMode

/**
 * Icon for a Valhalla maneuver type (valhalla/proto/descriptors/directions.proto,
 * TripLeg.Maneuver.Type). Roundabouts are driven counter-clockwise, and clockwise where people
 * drive on the left. The same mapping as the web app's directions/maneuvers.ts.
 */
@DrawableRes
fun maneuverIcon(type: Int, driveOnLeft: Boolean): Int = when (type) {
    1, 2, 3 -> R.drawable.ic_depart
    4, 5, 6 -> R.drawable.ic_arrive
    9, 18, 20 -> R.drawable.ic_arrow_slight_right // slight right, ramp right, exit right
    10 -> R.drawable.ic_arrow_right
    11 -> R.drawable.ic_arrow_sharp_right
    12 -> R.drawable.ic_uturn_right
    13 -> R.drawable.ic_uturn_left
    14 -> R.drawable.ic_arrow_sharp_left
    15 -> R.drawable.ic_arrow_left
    16, 19, 21 -> R.drawable.ic_arrow_slight_left
    23 -> R.drawable.ic_keep_right
    24 -> R.drawable.ic_keep_left
    25 -> R.drawable.ic_merge
    37 -> R.drawable.ic_merge_right
    38 -> R.drawable.ic_merge_left
    26 -> if (driveOnLeft) R.drawable.ic_roundabout_enter_clockwise else R.drawable.ic_roundabout_enter
    27 -> if (driveOnLeft) R.drawable.ic_roundabout_exit_clockwise else R.drawable.ic_roundabout_exit
    28, 29 -> R.drawable.ic_ferry
    else -> R.drawable.ic_arrow_straight // continue, becomes, stay straight, ramp straight, ...
}

/** The arrow of a lane (web: routeDetails.ts `laneIcon`). */
@DrawableRes
fun laneIcon(lane: Lane): Int = when (lane.arrow) {
    "left" -> R.drawable.ic_arrow_left
    "right" -> R.drawable.ic_arrow_right
    "slight left" -> R.drawable.ic_arrow_slight_left
    "slight right" -> R.drawable.ic_arrow_slight_right
    "sharp left" -> R.drawable.ic_arrow_sharp_left
    "sharp right" -> R.drawable.ic_arrow_sharp_right
    "uturn" -> if (lane.driveOnLeft) R.drawable.ic_uturn_right else R.drawable.ic_uturn_left
    else -> R.drawable.ic_arrow_straight
}

@get:DrawableRes
val Category.icon: Int
    get() = when (this) {
        Category.RESTAURANT -> R.drawable.ic_food
        Category.CAFE -> R.drawable.ic_cafe
        Category.SUPERMARKET -> R.drawable.ic_cart
        Category.FUEL -> R.drawable.ic_fuel
        Category.CHARGING -> R.drawable.ic_charging
        Category.PARKING -> R.drawable.ic_parking
        Category.PHARMACY -> R.drawable.ic_pharmacy
        Category.HOTEL -> R.drawable.ic_bed
        Category.ATM -> R.drawable.ic_atm
        Category.TOILETS -> R.drawable.ic_toilets
        Category.POST -> R.drawable.ic_post
        Category.BUTCHER -> R.drawable.ic_cart
        Category.BAKERY -> R.drawable.ic_cafe
        Category.HAIRDRESSER -> R.drawable.ic_pin
        Category.DOCTORS -> R.drawable.ic_pharmacy
        Category.BANK -> R.drawable.ic_atm
        Category.SIGHTS -> R.drawable.ic_camera
        Category.MUSEUM -> R.drawable.ic_camera
        Category.BAR -> R.drawable.ic_food
    }

/** A kind of place without a category: its places' icon. */
@get:DrawableRes
val ListedKind.icon: Int
    get() = when (this) {
        is Category -> icon
        is PlaceKind -> placeIcon(Place(id = id, name = id, lngLat = LngLat(0.0, 0.0), category = id))
    }

@Composable
fun label(kind: ListedKind): String = when (kind) {
    is Category -> stringResource(kind.label)
    is PlaceKind -> kind.name(stringResource(R.string.languageCode))
}

@get:StringRes
val Category.label: Int
    get() = when (this) {
        Category.RESTAURANT -> R.string.restaurant
        Category.CAFE -> R.string.cafe
        Category.SUPERMARKET -> R.string.supermarket
        Category.FUEL -> R.string.fuel
        Category.CHARGING -> R.string.charging
        Category.PARKING -> R.string.parking
        Category.PHARMACY -> R.string.pharmacy
        Category.HOTEL -> R.string.hotel
        Category.ATM -> R.string.atm
        Category.TOILETS -> R.string.toilets
        Category.POST -> R.string.post
        Category.BUTCHER -> R.string.butcher
        Category.BAKERY -> R.string.bakery
        Category.HAIRDRESSER -> R.string.hairdresser
        Category.DOCTORS -> R.string.doctors
        Category.BANK -> R.string.bank
        Category.SIGHTS -> R.string.sights
        Category.MUSEUM -> R.string.museum
        Category.BAR -> R.string.bar
    }

@get:StringRes
val Filter.label: Int
    get() = when (this) {
        Filter.OPEN -> R.string.openNow
        Filter.ALL_DAY -> R.string.open24h
        Filter.VEGAN -> R.string.filterVegan
        Filter.VEGETARIAN -> R.string.filterVegetarian
        Filter.GLUTEN_FREE -> R.string.filterGlutenFree
        Filter.OUTDOOR -> R.string.filterOutdoor
        Filter.WHEELCHAIR -> R.string.filterWheelchair
        Filter.TAKEAWAY -> R.string.filterTakeaway
        Filter.DELIVERY -> R.string.filterDelivery
        Filter.WIFI -> R.string.filterWifi
        Filter.CARDS -> R.string.filterCards
    }

/** Why a word of the search changed nothing (web: intentLabels.ts `NOTE_TEXT`). */
@get:StringRes
val Note.text: Int
    get() = when (this) {
        Note.PRICE -> R.string.notePrice
        Note.RATING -> R.string.noteRating
        Note.DUTY -> R.string.noteDuty
    }

@get:DrawableRes
val TravelMode.icon: Int
    get() = when (this) {
        TravelMode.CAR -> R.drawable.ic_car
        TravelMode.BIKE -> R.drawable.ic_bike
        TravelMode.WALK -> R.drawable.ic_walk
    }

@get:StringRes
val TravelMode.label: Int
    get() = when (this) {
        TravelMode.CAR -> R.string.car
        TravelMode.BIKE -> R.string.bike
        TravelMode.WALK -> R.string.walk
    }
