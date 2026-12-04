package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok

/** The traffic panel's sources (web: traffic/api.ts `fetchSources`, TrafficPanel.tsx). */
class TrafficSourcesTest {
    @Test
    fun `reads the service's sources and its live traffic stats`() = runTest {
        val http = FakeHttp()
        http.on("/api/traffic/v1/sources") { ok(fixture("traffic/sources.json")) }
        val sources = TrafficApi(http).sources()!!
        assertEquals("autobahn", sources.sources.first().id)
        assertEquals(8, sources.sources.size)
        assertTrue(sources.sources.all { it.homepage.startsWith("https://") })
        assertTrue(sources.liveTraffic.enabled)
        assertTrue(sources.liveTraffic.edgesWithTraffic > 0)
    }

    @Test
    fun `none without an answer, and no page that isn't https`() = runTest {
        val http = FakeHttp()
        assertNull(TrafficApi(http).sources())
        http.on("/api/traffic/v1/sources") {
            ok("""{"sources":[{"id":"x","homepage":"javascript:alert(1)","itemCount":3}],"liveTraffic":{"enabled":false}}""")
        }
        val s = TrafficApi(http).sources()!!.sources.single()
        assertEquals("", s.homepage)
        assertEquals(3, s.itemCount)
    }
}
