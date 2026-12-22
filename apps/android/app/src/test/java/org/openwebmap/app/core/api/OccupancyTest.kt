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

class OccupancyTest {
    private val place = Place("way:1", "Library", LngLat(8.5, 47.4), osmType = "way", osmId = 1L,
        tags = mapOf("opening_hours" to "Mo-Su 06:00-22:00"))
    private val now = Instant.parse("2026-12-20T09:40:00Z").toEpochMilli()
    private val chart = WeeklyOccupancy("city:1", List(7) { List(24) { 142 } })
    private fun venue(live: OccupancyReading? = null, typical: WeeklyOccupancy? = null, zone: String = "Europe/Zurich") =
        VenueOccupancy("City (CC0)", zone, live, typical)

    @Test
    fun `asks for all venues at once and picks the exact object here`() = runTest {
        val http = FakeHttp()
        http.on("/api/places/v1/occupancy") {
            ok("""{"venues":{"w1":{"source":"City (CC0)","timeZone":"Europe/Zurich","live":{"updated":"2026-12-20T09:32:28.512Z","until":"2026-12-20T10:02:28.512Z","count":88,"level":{"value":2,"of":4}}},
                "n1":{"source":"University (CC BY 4.0)","timeZone":"Europe/London","live":{"updated":"2026-12-20T09:32:00Z","until":"2026-12-20T09:42:00Z","count":7}}}}""")
        }
        var clock = now
        val api = OccupancyApi(http) { clock }
        val venue = checkNotNull(api.of(place))
        assertEquals(OccupancyLevel(2, 4), venue.live?.level)
        // another publisher's venue, without a scale, needs nothing of its own
        assertEquals("University (CC BY 4.0)", api.of(place.copy(osmType = "node"))?.source)
        assertNull(api.of(place.copy(osmId = 2L)))
        assertNull(api.of(place.copy(osmType = null, osmId = null)))
        assertTrue(http.requests.single().query.isEmpty())
        // new counts after a minute, a place without any isn't asked for again as soon
        clock += 61_000
        assertNull(api.of(place.copy(osmId = 2L)))
        assertEquals(1, http.requests.size)
        api.of(place)
        assertEquals(2, http.requests.size)
        assertEquals(88, venue.forCard(place, now)?.currentHourCount(now))
        val later = now + 21 * 60_000
        assertEquals(2, venue.forCard(place, later)?.live?.level?.value)
        assertNull(venue.currentHourCount(later))
        assertNull(venue.forCard(place, now + 30 * 60_000))
    }

    @Test
    fun `hides closed hours and preserves counts over 100 without a fresh reading`() {
        val card = checkNotNull(venue(OccupancyReading("2026-12-20T02:32:00Z", "2026-12-20T03:02:00Z", 3), chart).forCard(place, now - 7 * 3600_000))
        assertNull(card.live)
        assertEquals(6..21, hourRange(checkNotNull(card.typical)))
        assertEquals(142, card.typical?.week?.get(6)?.get(10))
    }

    @Test
    fun `masks the chart with the hours of the current season`() {
        val seasonal = place.copy(tags = mapOf("opening_hours" to "Oct-Mar Mo-Su 06:00-22:00; Apr-Sep Mo-Su 09:00-18:00"))
        fun hours(at: String) = hourRange(checkNotNull(venue(typical = chart).forCard(seasonal, Instant.parse(at).toEpochMilli())?.typical))
        assertEquals(6..21, hours("2026-12-20T09:40:00Z"))
        assertEquals(9..17, hours("2026-07-05T09:40:00Z"))
    }

    @Test
    fun `reads opening hours on the venue's own clock`() {
        val live = OccupancyReading("2026-12-20T21:32:00Z", "2026-12-20T22:02:00Z", 5)
        val at = Instant.parse("2026-12-20T21:40:00Z").toEpochMilli() // 22:40 in Zürich, 21:40 in London
        assertNull(venue(live).forCard(place, at))
        assertEquals(5, venue(live, zone = "Europe/London").forCard(place, at)?.live?.count)
    }
}
