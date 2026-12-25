package org.openwebmap.app

import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import java.io.File

class PlaceWeatherTest : ViewModelTestBase() {
    private val stop = LngLat(6.9399481, 50.9361799)
    private val search = CompletableDeferred<Unit>()
    private val weather = CompletableDeferred<Unit>()

    @Before
    fun holdReplies() {
        val fixtures = File("src/androidTest/assets/fixtures")
        http.on("/api/search/api") { search.await(); ok(fixtures.resolve("search-tramstop.json").readText()) }
        http.on("/api/places/v1/forecast") { weather.await(); ok(fixtures.resolve("forecast.json").readText()) }
        http.on("/api/places/v1/warnings") { weather.await(); ok(fixture("places/warnings.json")) }
        http.on("/api/places/v1/air") { weather.await(); ok(fixture("places/air-koeln.json")) }
    }

    private fun requests(forecast: Int, warnings: Int, air: Int) {
        assertEquals(forecast, http.to("/api/places/v1/forecast").size)
        assertEquals(warnings, http.to("/api/places/v1/warnings").size)
        assertEquals(air, http.to("/api/places/v1/air").size)
    }

    private fun resolve() {
        search.complete(Unit)
        idle()
        assertEquals(stop, vm.ui.value.place?.lngLat)
    }

    private fun finishWeather() {
        weather.complete(Unit)
        idle()
        val extras = vm.ui.value.placeExtras
        assertNotNull(extras.forecast)
        assertTrue(extras.warnings.isNotEmpty())
        assertNotNull(extras.air)
    }

    @Test
    fun `a map point and its search match share identical requests while the weather is in flight`() {
        vm.onPoiTapped("Tram Rudolfplatz", stop.copy(lon = 6.9399482))
        idle()
        requests(1, 1, 1)
        resolve()
        finishWeather()
        requests(1, 1, 1)
    }

    @Test
    fun `only air changes when a label moves within one forecast cell`() {
        vm.onLabelTapped("Rudolfplatz", stop.copy(lat = 50.9361698))
        idle()
        resolve()
        finishWeather()
        requests(1, 1, 2)
    }

    @Test
    fun `the four decimal boundary can change the forecast and warnings but keep the same air request`() {
        // Both longitudes round to 6.93995 at five decimals, but 6.9400 and 6.9399 at four.
        vm.onPoiTapped("Tram Rudolfplatz", stop.copy(lon = 6.9399510))
        idle()
        finishWeather()
        resolve()
        requests(2, 2, 1)
        assertNotNull(vm.ui.value.placeExtras.air)
    }

    @Test
    fun `two taps with the same rounded label id use the forecast for the second tap`() {
        vm.onLabelTapped("Rudolfplatz", stop.copy(lon = 6.9399510))
        idle()
        val id = vm.ui.value.place?.id
        requests(1, 1, 1)
        vm.onLabelTapped("Rudolfplatz", stop)
        idle()
        assertEquals(id, vm.ui.value.place?.id)
        requests(2, 2, 1)
        resolve()
        finishWeather()
        requests(2, 2, 1)
    }

    @Test
    fun `closing the resolved card cancels weather still in flight for its label`() {
        vm.onPoiTapped("Tram Rudolfplatz", stop.copy(lon = 6.9399482))
        idle()
        resolve()
        vm.back()
        weather.complete(Unit)
        idle()
        assertNull(vm.ui.value.place)
        assertNull(vm.ui.value.placeExtras.forecast)
        assertTrue(vm.ui.value.placeExtras.warnings.isEmpty())
        assertNull(vm.ui.value.placeExtras.air)
    }

    @Test
    fun `reopening the resolved card keeps its single pending media request`() {
        val held = CompletableDeferred<Unit>()
        val path = "/api/places/v1/media"
        http.on(path) { held.await(); ok("""{"summary":"Tram stop"}""") }
        vm.onPoiTapped("Tram Rudolfplatz", stop)
        resolve()
        val place = checkNotNull(vm.ui.value.place)
        assertNotNull(place.osmId)
        assertNull(vm.ui.value.placeExtras.media)
        assertEquals(1, http.to(path).size)
        vm.showPlace(place)
        held.complete(Unit)
        idle()
        assertEquals("Tram stop", vm.ui.value.placeExtras.media?.summary)
        assertEquals(1, http.to(path).size)
    }

    @Test
    fun `back cancels a photo lookup already started by the index worker`() {
        var cancelled = false
        val held = CompletableDeferred<Unit>()
        http.on("/api/places/v1/media") {
            try {
                held.await()
            } finally {
                cancelled = !held.isCompleted
            }
            ok("{}")
        }
        vm.onLabelTapped("Rudolfplatz", stop)
        resolve()
        vm.back()
        idle()
        assertTrue(cancelled)
        assertNull(vm.ui.value.place)
        assertNull(vm.ui.value.placeExtras.media)
    }

    @Test
    fun `a server switch drops completed media without sending the card to the new server`() {
        val path = "/api/places/v1/media"
        http.on(path) { ok("""{"summary":"Tram stop"}""") }
        vm.onPoiTapped("Tram Rudolfplatz", stop)
        resolve()
        val shown = checkNotNull(vm.ui.value.place)
        assertEquals("Tram stop", vm.ui.value.placeExtras.media?.summary)
        container.settings.update { it.copy(serverUrl = "https://other.invalid") }
        idle()
        assertEquals(shown, vm.ui.value.place)
        assertNull(vm.ui.value.placeExtras.media)
        assertEquals(1, http.to(path).size)
    }

    @Test
    fun `a switch before the match never asks the new server for the old place`() {
        vm.onPoiTapped("Tram Rudolfplatz", stop)
        idle()
        val shown = checkNotNull(vm.ui.value.place)
        container.settings.update { it.copy(serverUrl = "https://other.invalid") }
        idle()
        search.complete(Unit)
        idle()
        assertEquals(shown, vm.ui.value.place)
        assertTrue(http.to("/api/places/v1/media").isEmpty())
    }

    @Test
    fun `a reply from an old server cannot fill the card or prevent fresh weather for the same place`() {
        vm.onPoiTapped("Tram Rudolfplatz", stop)
        idle()
        requests(1, 1, 1)
        val place = checkNotNull(vm.ui.value.place)
        container.settings.update { it.copy(serverUrl = "https://other.invalid") }
        weather.complete(Unit)
        idle()
        assertNull(vm.ui.value.placeExtras.forecast)
        assertTrue(vm.ui.value.placeExtras.warnings.isEmpty())
        assertNull(vm.ui.value.placeExtras.air)

        vm.showPlace(place)
        idle()
        requests(2, 2, 2)
        assertNotNull(vm.ui.value.placeExtras.forecast)
    }

    @Test
    fun `only places by the water ask for tides, again when the card is of another beach`() {
        val path = "/api/places/v1/tides"
        http.on(path) { ok("""{"tides":{"events":[],"station":"Scheveningen","datum":"NAP","source":"Rijkswaterstaat"}}""") }
        search.complete(Unit)
        vm.onPoiTapped("Tram Rudolfplatz", stop)
        idle()
        assertTrue(http.to(path).isEmpty())
        val beach = checkNotNull(vm.ui.value.place).copy(id = "N1", category = "natural=beach")
        vm.showPlace(beach)
        idle()
        assertEquals("Scheveningen", vm.ui.value.placeExtras.tides?.station)
        http.on(path) { ok("{}") }
        vm.showPlace(beach.copy(id = "N2", lngLat = LngLat(4.5, 52.4)))
        idle()
        assertNull(vm.ui.value.placeExtras.tides)
        assertEquals(2, http.to(path).size)
    }
}
