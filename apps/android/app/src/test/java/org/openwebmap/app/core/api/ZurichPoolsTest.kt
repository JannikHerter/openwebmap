package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import java.time.Instant

class ZurichPoolsTest {
    private val city = Place("way:10696509", "Hallenbad City", LngLat(8.53287, 47.37209), osmType = "way", osmId = 10696509L,
        tags = mapOf("opening_hours" to "Mo-Su 06:00-22:00"))
    private val now = Instant.parse("2026-12-20T09:40:00Z").toEpochMilli()

    @Test
    fun `matches exact ways only and keeps the pool choice local`() = runTest {
        val oerlikon = city.copy(name = "Hallenbad Oerlikon", osmId = 37919724L)
        assertEquals("SSD-7", zurichPoolId(oerlikon))
        assertNull(zurichPoolId(oerlikon.copy(osmId = 755986847L))) // platform
        assertNull(zurichPoolId(city.copy(osmType = "node")))
        val http = FakeHttp()
        http.on("/api/places/v1/zurich-pools") {
            ok("""{"SSD-4":{"live":{"updated":"2026-12-20T09:32:28.512Z","count":88,"level":2}}}""")
        }
        val pool = checkNotNull(fetchPool(http, checkNotNull(zurichPoolId(city))))
        assertTrue(http.requests.single().query.isEmpty())
        assertEquals(88, pool.forCard(city, now)?.currentHourCount(now))
        val later = now + 21 * 60_000
        assertEquals(2, pool.forCard(city, later)?.live?.level)
        assertNull(pool.currentHourCount(later))
        assertNull(pool.forCard(city, now + 30 * 60_000))
    }

    @Test
    fun `hides closed hours and preserves counts over 100 without a fresh reading`() {
        val chart = WeeklyOccupancy("SSD-4", List(7) { List(24) { 142 } })
        val pool = PoolOccupancy(PoolReading("2026-12-20T02:32:00Z", 3, 1), chart)
        val card = checkNotNull(pool.forCard(city, now - 7 * 3600_000))
        assertNull(card.live)
        assertEquals(6..21, hourRange(checkNotNull(card.typical)))
        assertEquals(142, card.typical?.week?.get(6)?.get(10))
    }

    @Test
    fun `masks the chart with the hours of the current season`() {
        val seasonal = city.copy(tags = mapOf("opening_hours" to "Oct-Mar Mo-Su 06:00-22:00; Apr-Sep Mo-Su 09:00-18:00"))
        val pool = PoolOccupancy(typical = WeeklyOccupancy("SSD-4", List(7) { List(24) { 142 } }))
        fun hours(at: String) = hourRange(checkNotNull(pool.forCard(seasonal, Instant.parse(at).toEpochMilli())?.typical))
        assertEquals(6..21, hours("2026-12-20T09:40:00Z"))
        assertEquals(9..17, hours("2026-07-05T09:40:00Z"))
    }
}
