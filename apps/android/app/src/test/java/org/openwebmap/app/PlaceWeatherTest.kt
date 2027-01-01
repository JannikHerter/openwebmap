package org.openwebmap.app

import android.os.Looper
import android.os.SystemClock
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.robolectric.Shadows.shadowOf
import java.io.File
import java.time.Duration
import java.time.Instant

class PlaceWeatherTest : ViewModelTestBase() {
    private val stop = LngLat(6.9399481, 50.9361799)
    private val search = CompletableDeferred<Unit>()
    private val weather = CompletableDeferred<Unit>()

    @Before
    fun holdReplies() {
        container.clock = { Instant.parse("2026-12-03T19:00:00Z").toEpochMilli() }
        val fixtures = File("src/androidTest/assets/fixtures")
        http.on("/api/search/api") { search.await(); ok(fixtures.resolve("search-tramstop.json").readText()) }
        http.on("/api/places/v1/forecast") { weather.await(); ok(fixtures.resolve("forecast.json").readText()) }
        http.on("/api/places/v1/warnings") { weather.await(); ok(fixture("places/warnings.json")) }
        http.on("/api/places/v1/air") { weather.await(); ok(fixture("places/air-koeln.json")) }
    }

    @Test
    fun `a failed refresh keeps a reading only to its own expiry even offline`() {
        val path = "/api/places/v1/air"
        val start = Instant.parse("2026-12-03T21:40:00Z").toEpochMilli() - SystemClock.elapsedRealtime()
        container.clock = { start + SystemClock.elapsedRealtime() }
        val place = Place("test", "Rudolfplatz", stop)
        weather.complete(Unit)
        vm.showPlace(place, lookupAddress = false)
        vm.viewModelScope.launch { vm.followPlaceAir(place, container.settings.serverUrl) }
        idle()
        val air = checkNotNull(vm.ui.value.placeExtras.air)
        http.on(path) { HttpResponse(503, "") }
        fun advance(minutes: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMinutes(minutes))
        advance(15)
        assertEquals(2, http.to(path).size)
        assertEquals(air, vm.ui.value.placeExtras.air)
        vm.setOfflineMode(true)
        idle()
        advance(5)
        assertEquals(air, vm.ui.value.placeExtras.air) // the 18:00 measurement is exactly four hours old
        advance(1)
        assertNull(vm.ui.value.placeExtras.air)
        advance(15)
        assertEquals(2, http.to(path).size)
        // The gateway's cached reply must not put an expired measurement back.
        http.on(path) { ok(fixture("places/air-koeln.json")) }
        vm.setOfflineMode(false)
        idle()
        assertEquals(3, http.to(path).size)
        assertNull(vm.ui.value.placeExtras.air)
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
        assertTrue(extras.warnings?.warnings?.isNotEmpty() == true)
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
        assertNull(vm.ui.value.placeExtras.warnings)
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
        assertNull(vm.ui.value.placeExtras.warnings)
        assertNull(vm.ui.value.placeExtras.air)

        vm.showPlace(place)
        idle()
        requests(2, 2, 2)
        assertNotNull(vm.ui.value.placeExtras.forecast)
    }
}
