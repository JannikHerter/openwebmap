package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.BUILT_IN_REGION
import org.openwebmap.app.core.geo.ServedRegion
import org.openwebmap.app.core.geo.servedMapDate
import org.openwebmap.app.core.geo.servedRegion
import org.openwebmap.app.core.geo.setServedRegion
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.testing.FakeHttp
import java.time.LocalDate

/** Port of apps/web/src/lib/servedRegion.app.test.ts, as far as it isn't about the map. */
class RegionStoreTest {
    private val http = FakeHttp().apply { serverUrl = "https://a.example" }
    private var kept: String? = null
    private var answer = HttpResponse(200, """{"format":1,"version":"20261223","countries":["de","fr"],"bounds":[-5.2,41.3,15.1,55.1],"roadLimitM":2000000}""")
    private val more = ServedRegion(setOf("de", "fr"), BBox(-5.2, 41.3, 15.1, 55.1), 2_000_000.0)

    private fun start() = RegionStore(http, { kept }) { kept = it }

    init {
        http.on("/tiles/region.json") { answer }
    }

    @After
    fun back() = setServedRegion(BUILT_IN_REGION)

    @Test
    fun `asks once per start and starts with the last answer`() = runTest {
        val store = start()
        assertEquals(BUILT_IN_REGION, servedRegion.value)
        store.refresh()
        store.refresh()
        assertEquals(more, servedRegion.value)
        assertEquals(LocalDate.of(2026, 12, 23), servedMapDate.value)
        assertEquals(2_000_000.0, routeLimitM(TravelMode.CAR, RouteOptions()), 0.0)
        assertEquals(300_000.0, routeLimitM(TravelMode.WALK, RouteOptions()), 0.0)
        assertEquals(1, http.to("/tiles/region.json").size)

        setServedRegion(BUILT_IN_REGION)
        start()
        assertEquals(more, servedRegion.value)
        assertEquals(LocalDate.of(2026, 12, 23), servedMapDate.value)
    }

    @Test
    fun `a server that doesn't answer changes nothing and is asked again`() = runTest {
        start().refresh()
        val store = start()
        val good = answer
        // (the second: a hotspot's login page)
        for (status in listOf(502, 200)) {
            answer = HttpResponse(status, "<html>")
            store.refresh()
            assertEquals(more, servedRegion.value)
        }
        answer = good
        store.refresh()
        store.refresh()
        assertEquals(4, http.to("/tiles/region.json").size)
    }

    @Test
    fun `another server, or one without the file, has the app's own region`() = runTest {
        val store = start()
        store.refresh()
        http.serverUrl = "https://b.example"
        answer = HttpResponse(204, "")
        store.refresh()
        assertEquals(BUILT_IN_REGION, servedRegion.value)
        assertNull(servedMapDate.value)
        assertNull(kept)
    }
}
