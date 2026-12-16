package org.openwebmap.app

import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.ok
import org.openwebmap.app.ui.CameraCommand
import org.openwebmap.app.ui.Load
import org.openwebmap.app.ui.Panel
import java.io.File

class NearbyFeedTest : ViewModelTestBase() {
    private val feed = "/api/places/v1/fuel"
    private val moves = mutableListOf<CameraCommand>()

    private fun openList(): CompletableDeferred<Unit> {
        val gate = CompletableDeferred<Unit>()
        http.on("/api/search/reverse") { ok(File("src/androidTest/assets/fixtures/nearby-fuel.json").readText()) }
        http.on(feed) {
            gate.await()
            ok("""{"stations":[{"id":"mtsk:new","name":"Near","lngLat":[6.9588,50.941],"prices":{"e10":1.719}}]}""")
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
    fun `a station opened before prices arrive waits for the area response`() {
        val gate = openList()
        val place = vm.ui.value.categoryPlaces.first()
        vm.showPlace(place)
        val prices = vm.viewModelScope.launch { vm.refreshLive(place) }
        idle()
        assertTrue(prices.isActive)
        assertEquals(1, http.to(feed).size)
        gate.complete(Unit)
        idle()
        assertTrue(prices.isCompleted && !prices.isCancelled)
        assertEquals(1, http.to(feed).size)
        assertTrue(vm.ui.value.placeExtras.live != null)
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
