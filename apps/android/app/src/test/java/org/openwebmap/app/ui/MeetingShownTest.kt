package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.trip.MeetingPlace
import org.openwebmap.app.data.Prefs

/** The places to meet stay with the trip and mode they were found for (web: TripTools' `key`). */
class MeetingShownTest {
    private val koeln = Place(id = "k", name = "Köln", lngLat = LngLat(6.958, 50.941))
    private val bonn = Place(id = "b", name = "Bonn", lngLat = LngLat(7.100, 50.734))
    private val bruehl = Place(id = "br", name = "Brühl", lngLat = LngLat(6.905, 50.829))
    private val cafe = MeetingPlace(Place(id = "c", name = "Café", lngLat = LngLat(7.02, 50.84)), listOf(1200.0, 1100.0))

    private val car = Prefs(serverUrl = "")
    private val walk = car.copy(mode = TravelMode.WALK)

    private fun found(trip: UiState, prefs: Prefs) =
        trip.copy(meeting = MeetingSearch(checkNotNull(trip.meetingKey(prefs)), Load.DONE, listOf(cafe)))

    @Test
    fun `gone once a place moved, a stop came in or the mode changed`() {
        val ui = found(UiState(from = koeln, to = bonn), car)
        assertNull(ui.copy(to = bruehl).meetingShown(car))
        assertNull(ui.copy(via = listOf(bruehl)).meetingShown(car))
        assertNull(ui.meetingShown(car.copy(mode = TravelMode.BIKE)))
        // and back again: the same trip shows them again
        assertEquals(listOf(cafe), ui.copy(to = bruehl).copy(to = bonn).meetingShown(car)?.places)
    }

    @Test
    fun `only the options the matrix uses count, including a shared trip's own options`() {
        val ui = found(UiState(from = koeln, to = bonn), car)
        val tolls = RouteOptions(avoidTolls = true)
        assertNull(ui.meetingShown(car.copy(routeOptions = tolls)))
        assertNull(ui.copy(linkOptions = tolls).meetingShown(car))
        assertNull(ui.copy(linkOptions = RouteOptions(vehicle = Vehicle.TRUCK, truckHeightM = null)).meetingShown(car))
        assertEquals(Load.DONE, ui.meetingShown(car.copy(routeOptions = RouteOptions(evRangeKm = 200)))?.load)
        assertEquals(Load.DONE, ui.copy(linkOptions = RouteOptions()).meetingShown(car.copy(routeOptions = tolls))?.load)
    }

    @Test
    fun `my location counts as itself, not where the phone is just now`() {
        val ui = found(UiState(from = null, to = bonn), walk)
        assertEquals(listOf(cafe), ui.meetingShown(walk)?.places)
    }
}
