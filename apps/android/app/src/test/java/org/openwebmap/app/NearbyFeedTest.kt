package org.openwebmap.app

import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.boxAround
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.NearbyHours
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.ok
import org.openwebmap.app.ui.CameraCommand
import org.openwebmap.app.ui.Load
import org.openwebmap.app.ui.Panel
import java.io.File

class NearbyFeedTest : ViewModelTestBase() {
    private val feed = "/api/places/v1/fuel"
    private val ratings = "/api/places/v1/reviews/summary"
    private val moves = mutableListOf<CameraCommand>()

    private fun openList(): CompletableDeferred<Unit> {
        val gate = CompletableDeferred<Unit>()
        http.on("/api/search/reverse") { ok(File("src/androidTest/assets/fixtures/nearby-fuel.json").readText()) }
        http.on(feed) {
            gate.await()
            ok(
                """{"stations":[
                    {"id":"mtsk:new","name":"Near","lngLat":[6.9588,50.941],"prices":{"e10":1.719}},
                    {"id":"mtsk:total","name":"Total","lngLat":[6.9621,50.9314],"prices":{"e10":1.689}}
                ]}""",
            )
        }
        vm.viewModelScope.launch { vm.camera.collect { moves += it } }
        idle()
        moves.clear()
        vm.openCategory(Category.FUEL, Place("center", "Dom", LngLat(6.9583, 50.9413)))
        idle()
        assertEquals(1, http.to(feed).size)
        assertEquals(Load.LOADING, vm.ui.value.categoryLoad)
        assertEquals(4, vm.ui.value.categoryPlaces.size)
        assertFalse(moves.any { it is CameraCommand.Fit })
        return gate
    }

    @Test
    fun `show the index results first then add live stations and fit once`() {
        val gate = openList()
        gate.complete(Unit)
        idle()
        val ui = vm.ui.value
        assertEquals(Load.DONE, ui.categoryLoad)
        assertEquals(5, ui.categoryPlaces.size)
        assertEquals("mtsk:new", ui.categoryPlaces.first().id)
        assertEquals(1.719, ui.categoryFuel.getValue("mtsk:new").price, 0.0)
        assertEquals(1, moves.count { it is CameraCommand.Fit })
        assertEquals(1, http.to(feed).size)
    }

    @Test
    fun `a wide parking search uses stored counts even when the only site is right in the middle`() {
        val center = LngLat(6.406, 50.5178)
        val parking = "/api/places/v1/parking"
        http.on("/api/search/reverse") { ok("""{"features":[]}""") }
        http.on(parking) {
            ok("""{"sites":[{"id":"city:star.A","source":"city","name":"P+R Nord","lngLat":[6.406,50.5178],"free":12,"standardSpacesFor":"STAR"}]}""")
        }
        vm.onViewChanged(center, 16.0, boxAround(center, 500.0))
        vm.openCategory(Category.PARKING)
        idle()
        val ui = vm.ui.value
        assertEquals(Load.DONE, ui.categoryLoad)
        assertEquals("city:star.A", ui.categoryPlaces.single().id)
        val count = ui.categoryLive.counts(emptySet()).getValue("city:star.A")
        assertEquals(12, count.free)
        assertEquals("STAR", count.standardSpacesFor)
        assertEquals(2, http.to(parking).size)
        assertTrue(http.to(parking).all { it.param("cachedBbox") != null && it.param("bbox") == null })
    }

    @Test
    fun `parking counts are asked fresh again once another time makes the search smaller`() {
        val center = LngLat(6.406, 50.5178)
        val parking = "/api/places/v1/parking"
        // Three car parks 500 m north. Without opening hours none is known to be open.
        val rows = (1..3).joinToString(",") {
            """{"type":"Feature","geometry":{"type":"Point","coordinates":[6.40$it,50.5223]},
                "properties":{"osm_type":"W","osm_id":$it,"osm_key":"amenity","osm_value":"parking","name":"Lot $it"}}"""
        }
        http.on("/api/search/reverse") { ok("""{"features":[$rows]}""") }
        http.on(parking) {
            ok("""{"sites":[{"id":"rdw:a","name":"Garage","lngLat":[6.406,50.5178],"free":12}]}""")
        }
        vm.onViewChanged(center, 16.0, boxAround(center, 500.0))
        vm.setNearbyHours(NearbyHours.Now)
        vm.openCategory(Category.PARKING)
        idle()
        assertEquals(4, vm.ui.value.categoryPlaces.size)
        assertTrue(vm.ui.value.categoryParkingCachedOnly)
        assertTrue(http.to(parking).all { it.param("cachedBbox") != null })

        // Any time: 1 km has enough car parks.
        http.requests.clear()
        vm.setNearbyHours(null)
        idle()
        assertEquals(Load.DONE, vm.ui.value.categoryLoad)
        assertFalse(vm.ui.value.categoryParkingCachedOnly)
        assertEquals(12, vm.ui.value.categoryLive.counts(emptySet()).getValue("rdw:a").free)
        assertTrue(http.to(parking).isNotEmpty())
        assertTrue(http.to(parking).all { it.param("bbox") != null && it.param("cachedBbox") == null })

        vm.setNearbyHours(NearbyHours.Now)
        idle()
        assertTrue(vm.ui.value.categoryParkingCachedOnly)
    }

    @Test
    fun `a station opened before prices arrive waits for the area response`() {
        val gate = openList()
        val place = vm.ui.value.categoryPlaces.single { it.name == "Total" }
        vm.showPlace(place)
        val prices = vm.viewModelScope.launch { vm.refreshLive(place) }
        idle()
        assertTrue(prices.isActive)
        assertEquals(1, http.to(feed).size)
        gate.complete(Unit)
        idle()
        assertTrue(prices.isCompleted && !prices.isCancelled)
        assertEquals(1, http.to(feed).size)
        val fuel = checkNotNull(vm.ui.value.placeExtras.live.fuel)
        assertEquals("mtsk:total", fuel.id)
        assertEquals(1.689, fuel.prices.getValue("e10"), 0.0)
    }

    @Test
    fun `changing servers cancels the provisional list and the waiting station without sending their lookups`() {
        val gate = openList()
        val station = vm.ui.value.categoryPlaces.first()
        vm.showPlace(station)
        val prices = vm.viewModelScope.launch { vm.refreshLive(station) }
        idle()
        assertTrue(prices.isActive)
        vm.openSettings()
        val searches = http.to("/api/search/reverse").size
        assertTrue(vm.setServerUrl("https://second.example"))
        idle()
        gate.complete(Unit)
        idle()
        assertTrue(prices.isCompleted)
        assertEquals(1, http.to(feed).size)
        assertTrue(http.to(ratings).isEmpty())
        assertTrue(vm.back())
        assertTrue(vm.back())
        idle()
        val list = vm.ui.value
        assertEquals(Panel.CATEGORY, list.panel)
        assertEquals(Load.ERROR, list.categoryLoad)
        assertTrue(list.categoryPlaces.isEmpty())
        assertTrue(list.categoryFuel.isEmpty())
        assertEquals(searches, http.to("/api/search/reverse").size)

        vm.retryCategory()
        idle()
        assertEquals(Load.DONE, vm.ui.value.categoryLoad)
        assertEquals(5, vm.ui.value.categoryPlaces.size)
        assertEquals(2, http.to(feed).size)
        assertEquals(1, http.to(ratings).size)
    }

    @Test
    fun `a server change in another activity also removes finished online rows and their prices`() {
        openList().complete(Unit)
        idle()
        assertTrue(vm.ui.value.categoryFuel.isNotEmpty())
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        assertEquals(Load.ERROR, vm.ui.value.categoryLoad)
        assertTrue(vm.ui.value.categoryPlaces.isEmpty())
        assertTrue(vm.ui.value.categoryFuel.isEmpty())
        assertEquals(1, http.to(feed).size)
    }

    @Test
    fun `saving the same server leaves an in-flight list and its rating request intact`() {
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        idle()
        val gate = openList()
        assertTrue(vm.setServerUrl("https://FIRST.example/"))
        gate.complete(Unit)
        idle()
        assertEquals(Load.DONE, vm.ui.value.categoryLoad)
        assertEquals(5, vm.ui.value.categoryPlaces.size)
        assertEquals(1, http.to(ratings).size)
        assertEquals(1, http.to(feed).size)
    }

    @Test
    fun `back to the provisional list fits only once when stations arrive`() {
        val gate = openList()
        vm.showPlace(vm.ui.value.categoryPlaces.first())
        idle()
        moves.clear() // The selected place may have its own bounds.
        vm.back()
        idle()
        assertEquals(Panel.CATEGORY, vm.ui.value.panel)
        assertFalse(moves.any { it is CameraCommand.Fit })
        gate.complete(Unit)
        idle()
        assertEquals(1, moves.count { it is CameraCommand.Fit })
        // Once the list is complete, Back must fit it immediately.
        vm.showPlace(vm.ui.value.categoryPlaces.first())
        idle()
        moves.clear()
        vm.back()
        idle()
        assertEquals(1, moves.count { it is CameraCommand.Fit })
    }

    @Test
    fun `back still fits when a gesture cancelled the automatic fit`() {
        val gate = openList()
        vm.onMapMovedByUser()
        vm.showPlace(vm.ui.value.categoryPlaces.first())
        idle()
        moves.clear()
        vm.back()
        idle()
        assertEquals(1, moves.count { it is CameraCommand.Fit })
        gate.complete(Unit)
        idle()
        assertEquals(1, moves.count { it is CameraCommand.Fit })
    }

    @Test
    fun `a late feed does not move the map away from the place just opened`() {
        val gate = openList()
        val place = vm.ui.value.categoryPlaces.first()
        vm.showPlace(place)
        idle()
        val before = moves.toList()
        gate.complete(Unit)
        idle()
        assertEquals(Panel.PLACE, vm.ui.value.panel)
        assertEquals(place.id, vm.ui.value.place?.id)
        assertEquals(before, moves)
        assertTrue(vm.ui.value.categoryPlaces.any { it.id == "mtsk:new" })
    }
}
