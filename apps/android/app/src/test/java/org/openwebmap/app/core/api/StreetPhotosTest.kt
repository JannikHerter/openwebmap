package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok

/** The street photo viewer's requests (web: street/StreetViewer.tsx). */
class StreetPhotosTest {
    private val http = FakeHttp()
    private val api = PlacesApi(http) { "en" }

    @Test
    fun `close map views share a coarse search and only draw credited proxy images with a position`() = runTest {
        val at = LngLat(11.57549, 48.13715)
        assertEquals(null, streetArea(at, 15.9))
        val area = checkNotNull(streetArea(at, 16.0))
        assertEquals(area, streetArea(LngLat(11.5754, 48.1371), 17.0))
        assertTrue(checkNotNull(streetArea(at, 18.0)).close)
        val path = "/api/places/v1/street/viewpoints"
        val photo = """{"id":"7","collection":"commons","panorama":true,"source":"Wikimedia Commons","license":"CC BY-SA 4.0","lngLat":[11.5755,48.13647],"url":"/api/places/v1/image/x","sourceUrl":"https://commons.wikimedia.org/wiki/File:x.jpg"}"""
        http.on(path) {
            ok("""{"pictures":[$photo,${photo.replace("/api/places/v1/image/x", "https://example.com/x")},${photo.replace("48.13647", "100")},${photo.replace("CC BY-SA 4.0", "")}]}""")
        }
        val picture = checkNotNull(api.streetViewpoints(area, "https://first.example")).single()
        assertEquals("7", picture.id)
        assertTrue(picture.panorama)
        val request = http.to(path).single()
        assertEquals("https://first.example", request.server)
        assertEquals(mapOf("lon" to "11.5750", "lat" to "48.1370", "close" to "0"), request.query.toMap())
        http.on(path) { HttpResponse(502, "") }
        assertEquals(null, api.streetViewpoints(area, "https://first.example"))
    }

    @Test
    fun `the nearest photo, through our proxy, with its neighbour in the sequence`() = runTest {
        http.on("/api/places/v1/street") { ok(fixture("places/street-koeln.json")) }
        val found = api.streetPicture(LngLat(6.9583, 50.9413)) as StreetResult.Found
        assertTrue(found.picture.url.startsWith("/api/places/v1/image/"))
        assertTrue(found.picture.sourceUrl.startsWith("https://"))
        assertEquals("JoKa60", found.picture.author)
        // an answer that names no source: a server from before Commons
        assertEquals("Panoramax", found.picture.source)
        val query = http.to("/api/places/v1/street").single().query.toMap()
        assertEquals("50.941300", query["lat"])
        assertEquals("6.958300", query["lon"])
        // the one before: by its sequence and id
        val prev = found.picture.prev!!
        http.on("/api/places/v1/street/${prev.collection}/${prev.id}") { ok(fixture("places/street-koeln.json")) }
        assertTrue(api.streetPicture(prev) is StreetResult.Found)
    }

    @Test
    fun `a Commons 360° picture is credited to Commons`() = runTest {
        http.on("/api/places/v1/street") {
            ok("""{"picture":{"id":"203922931","collection":"commons","lngLat":[13.3895,52.5139],"url":"/api/places/v1/image/x?src=y","panorama":true,"author":"eserte","license":"CC BY-SA 4.0","source":"Wikimedia Commons","sourceUrl":"https://commons.wikimedia.org/wiki/File:x.jpg"}}""")
        }
        val found = api.streetPicture(LngLat(13.3895, 52.5139)) as StreetResult.Found
        assertEquals("Wikimedia Commons", found.picture.source)
        assertEquals(null, found.picture.azimuth)
    }

    @Test
    fun `none near, no answer, and nothing that isn't ours`() = runTest {
        http.on("/api/places/v1/street") { ok("""{"picture":null}""") }
        assertEquals(StreetResult.None, api.streetPicture(LngLat(6.0, 50.0)))
        http.on("/api/places/v1/street") { ok("""{"picture":{"id":"a","collection":"b","url":"https://evil.example/x.jpg","sourceUrl":"https://x"}}""") }
        assertEquals(StreetResult.Failed, api.streetPicture(LngLat(6.0, 50.0)))
        http.on("/api/places/v1/street") { HttpResponse(502, "") }
        assertEquals(StreetResult.Failed, api.streetPicture(LngLat(6.0, 50.0)))
        // ids that would leave the path are not asked for
        assertEquals(StreetResult.Failed, api.streetPicture(StreetPictureRef("../../x", "1")))
        assertTrue(http.requests.none { it.path.contains("..") })
    }
}
