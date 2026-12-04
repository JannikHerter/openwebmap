package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.trip.MeetingPlace

/** The places to meet stay with the trip and mode they were found for (web: TripTools' `key`). */
class MeetingShownTest {
    private val koeln = Place(id = "k", name = "Köln", lngLat = LngLat(6.958, 50.941))
    private val bonn = Place(id = "b", name = "Bonn", lngLat = LngLat(7.100, 50.734))
    private val bruehl = Place(id = "br", name = "Brühl", lngLat = LngLat(6.905, 50.829))
    private val cafe = MeetingPlace(Place(id = "c", name = "Café", lngLat = LngLat(7.02, 50.84)), listOf(1200.0, 1100.0))

    private fun found(trip: UiState, mode: TravelMode) =
        trip.copy(meeting = listOf(cafe), meetingLoad = Load.DONE, meetingFor = trip.meetingKey(mode))

    @Test
    fun `shown for the same trip and mode`() {
        val ui = found(UiState(from = koeln, to = bonn), TravelMode.CAR)
        assertEquals(listOf(cafe), ui.meetingShown(TravelMode.CAR))
        assertEquals(Load.DONE, ui.meetingLoadShown(TravelMode.CAR))
    }

    @Test
    fun `gone once a place moved, a stop came in or the mode changed`() {
        val ui = found(UiState(from = koeln, to = bonn), TravelMode.CAR)
        // the destination dragged elsewhere: the times were for the old one
        assertEquals(emptyList<MeetingPlace>(), ui.copy(to = bruehl).meetingShown(TravelMode.CAR))
        assertEquals(emptyList<MeetingPlace>(), ui.copy(via = listOf(bruehl)).meetingShown(TravelMode.CAR))
        assertEquals(emptyList<MeetingPlace>(), ui.meetingShown(TravelMode.BIKE))
        assertEquals(Load.IDLE, ui.meetingLoadShown(TravelMode.BIKE))
        // and back again: the same trip shows them again
        assertEquals(listOf(cafe), ui.copy(to = bruehl).copy(to = bonn).meetingShown(TravelMode.CAR))
    }

    @Test
    fun `my location counts as itself, not where the phone is just now`() {
        val ui = found(UiState(from = null, to = bonn), TravelMode.WALK)
        assertEquals(listOf(cafe), ui.meetingShown(TravelMode.WALK))
    }
}
