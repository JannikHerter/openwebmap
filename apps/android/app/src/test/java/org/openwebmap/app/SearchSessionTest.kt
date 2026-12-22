package org.openwebmap.app

import android.os.Looper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.car.COLOGNE
import org.openwebmap.app.car.FakeLocation
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.parseQuery
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.ui.Load
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration
import java.util.concurrent.TimeUnit

class SearchSessionTest : ViewModelTestBase() {
    @Test
    fun `a failed category location lookup leaves the name search running`() {
        val query = "pizza in Köln"
        http.on("/api/search/api") { ok("""{"features":[]}""") }
        vm.openSearch()
        vm.onQueryChange(query)
        vm.openIntent(checkNotNull(parseQuery(query).intent), query)
        shadowOf(Looper.getMainLooper()).idleFor(300, TimeUnit.MILLISECONDS)
        assertEquals(Load.DONE, vm.ui.value.searchLoad)
    }

    @Test
    fun `rows stay on screen while typing with a moving position and submit asks for the exact text`() {
        val path = "/api/search/api"
        val answer = fixture("search/koelner-dom-native.json")
        http.on(path) { ok(answer) }
        // the user's dot is on the visible map: the search looks around each new fix
        vm.onViewChanged(COLOGNE, 14.0, BBox(6.9, 50.9, 7.0, 51.0))
        var lon = COLOGNE.lon
        fun type(text: String) {
            lon += 0.0001
            (container.location as FakeLocation).emit(Fix(LngLat(lon, COLOGNE.lat)))
            vm.onQueryChange(text)
            idle()
        }
        vm.openSearch()
        type("Kö")
        type("Köl")
        assertEquals(Load.LOADING, vm.ui.value.searchLoad)
        assertTrue(vm.ui.value.results.any { it.id == "W4532022" })
        for (text in listOf("Kölner", "Kölner X", "Kölner Domkloster 4", "Kölner")) {
            type(text)
            assertTrue(text, vm.ui.value.results.any { it.id == "W4532022" })
        }
        type("Kölner Dom")
        vm.submitSearch()
        idle()
        assertEquals(Load.DONE, vm.ui.value.searchLoad)
        assertEquals("Kölner Dom", http.to(path).last().param("q"))
        val requests = http.to(path).size
        vm.submitSearch()
        idle()
        assertTrue(http.to(path).size > requests)
        // no answer to the search key: an error, above the results it had
        val results = vm.ui.value.results
        http.on(path) { HttpResponse(500, "") }
        vm.submitSearch()
        idle()
        assertEquals(Load.ERROR, vm.ui.value.searchLoad)
        assertEquals(results, vm.ui.value.results)
        vm.onQueryChange("")
        assertTrue(vm.ui.value.results.isEmpty())
    }

    @Test
    fun `a repeat is instant but an open search gets fresh results after deep sleep`() {
        val path = "/api/search/api"
        val query = "Kölner Dom"
        val answer = fixture("search/lookup-cologne-cathedral-en.json")
        http.on(path) { ok(answer) }
        val main = shadowOf(Looper.getMainLooper())
        vm.openSearch()
        vm.onQueryChange(query)
        main.idleFor(300, TimeUnit.MILLISECONDS)
        val requests = http.to(path).size
        assertTrue(requests > 0)
        assertTrue(vm.ui.value.results.isNotEmpty())

        vm.onQueryChange("")
        vm.onQueryChange(query)
        assertEquals(Load.DONE, vm.ui.value.searchLoad)
        assertTrue(vm.ui.value.results.isNotEmpty())
        assertEquals(requests, http.to(path).size)

        vm.onQueryChange("")
        ShadowSystemClock.simulateDeepSleep(Duration.ofMinutes(1))
        vm.onQueryChange(query)
        main.idleFor(300, TimeUnit.MILLISECONDS)
        assertTrue(http.to(path).size > requests)
        assertEquals(Load.DONE, vm.ui.value.searchLoad)
    }

    @Test
    fun `a route area's own label leaves a tapped place and its kind as they are`() {
        http.on("/api/search/api") {
            ok("""{"features":[{"properties":{"name":"Rathaus","type":"house"},"geometry":{"coordinates":[11.5755,48.1374]}}]}""")
        }
        vm.onPoiTapped("Rathaus", LngLat(11.5755, 48.1374), kind = "townhall")
        idle()
        assertTrue(http.to("/api/search/api").isNotEmpty())
        assertEquals("amenity=townhall", vm.ui.value.place?.category)
        assertTrue(checkNotNull(vm.ui.value.place).id.startsWith("poi:"))
    }
}
