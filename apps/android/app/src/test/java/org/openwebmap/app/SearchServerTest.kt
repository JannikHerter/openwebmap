package org.openwebmap.app

import android.os.Looper
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.parseQuery
import org.openwebmap.app.testing.ok
import org.openwebmap.app.ui.Load
import org.openwebmap.app.ui.Panel
import org.robolectric.Shadows.shadowOf
import java.io.File
import java.util.concurrent.TimeUnit

class SearchServerTest : ViewModelTestBase() {
    private val search = CompletableDeferred<Unit>()
    private val query = "Tankstelle"
    private val path = "/api/search/api"

    @Before
    fun openSettingsWhileSearching() {
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        val fuel = File("src/androidTest/assets/fixtures/nearby-fuel.json").readText()
        http.on(path) { search.await(); ok(fuel) }
        http.on("/api/search/reverse") { ok(fuel) }
        http.on("/api/places/v1/media") { ok("{}") }
        vm.openSearch(near = Place("center", "Dom", LngLat(6.9583, 50.9413)))
        vm.onQueryChange(query)
        shadowOf(Looper.getMainLooper()).idleFor(300, TimeUnit.MILLISECONDS)
        assertTrue(http.to(path).isNotEmpty())

        // The local category suggestion works before the search by name returns.
        vm.openIntent(checkNotNull(parseQuery(query).intent), query)
        idle()
        vm.showPlace(vm.ui.value.categoryPlaces.first())
        vm.openSettings()
        idle()
        assertEquals(Panel.SETTINGS, vm.ui.value.panel)
        assertEquals(Load.LOADING, vm.ui.value.searchLoad)
    }

    private fun returnToSearch() {
        repeat(3) { assertTrue(vm.back()) }
        idle()
        assertEquals(Panel.SEARCH, vm.ui.value.panel)
    }

    @Test
    fun `switching servers clears the hidden search without replaying it`() {
        val requests = http.to(path).size
        assertTrue(vm.setServerUrl("https://second.example"))
        returnToSearch()
        assertEquals(Load.IDLE, vm.ui.value.searchLoad)
        assertEquals("", vm.ui.value.query)
        search.complete(Unit)
        shadowOf(Looper.getMainLooper()).idleFor(300, TimeUnit.MILLISECONDS)
        assertTrue(vm.ui.value.results.isEmpty())
        assertEquals(Load.IDLE, vm.ui.value.searchLoad)
        assertEquals(requests, http.to(path).size)
    }

    @Test
    fun `switching servers drops results that arrived under Settings`() {
        search.complete(Unit)
        idle()
        assertTrue(vm.ui.value.results.isNotEmpty())
        assertTrue(vm.setServerUrl("https://second.example"))
        returnToSearch()
        assertTrue(vm.ui.value.results.isEmpty())
        assertEquals(Load.IDLE, vm.ui.value.searchLoad)
    }

    @Test
    fun `a different activity switching servers also cancels a hidden search`() {
        val requests = http.to(path).size
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        search.complete(Unit)
        returnToSearch()
        assertEquals("", vm.ui.value.query)
        assertTrue(vm.ui.value.results.isEmpty())
        assertEquals(Load.IDLE, vm.ui.value.searchLoad)
        assertEquals(requests, http.to(path).size)
    }

    @Test
    fun `saving the same normalized URL lets the hidden search finish`() {
        assertTrue(vm.setServerUrl("https://FIRST.example/"))
        returnToSearch()
        assertEquals(query, vm.ui.value.query)
        assertEquals(Load.LOADING, vm.ui.value.searchLoad)
        search.complete(Unit)
        idle()
        assertEquals(Load.DONE, vm.ui.value.searchLoad)
        assertTrue(vm.ui.value.results.isNotEmpty())
    }
}
