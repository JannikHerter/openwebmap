package org.openwebmap.app

import android.os.Looper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.ui.Load
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration
import java.util.concurrent.TimeUnit

class SearchSessionTest : ViewModelTestBase() {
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
