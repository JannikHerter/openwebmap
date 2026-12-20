package org.openwebmap.app

import android.os.Looper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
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
    fun `a preview can be chosen only while it fits and submit always asks for the exact text`() {
        val path = "/api/search/api"
        val answer = fixture("search/koelner-dom-native.json")
        http.on(path) { ok(answer) }
        vm.openSearch()
        vm.onQueryChange("Kö")
        vm.onQueryChange("Köl")
        idle()
        val place = vm.ui.value.results.first { it.id == "W4532022" }
        assertEquals(Load.LOADING, vm.ui.value.searchLoad)
        assertTrue(vm.canChooseResult("Köl", place))
        vm.onQueryChange("Kölner X")
        assertTrue(vm.ui.value.results.isEmpty())
        assertTrue(!vm.canChooseResult("Köl", place))
        vm.onQueryChange("Kölner Dom")
        vm.submitSearch()
        idle()
        assertEquals(Load.DONE, vm.ui.value.searchLoad)
        assertEquals("Kölner Dom", http.to(path).last().param("q"))
        val requests = http.to(path).size
        vm.submitSearch()
        idle()
        assertTrue(http.to(path).size > requests)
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
}
