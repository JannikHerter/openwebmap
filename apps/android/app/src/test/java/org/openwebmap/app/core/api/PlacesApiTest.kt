package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

class PlacesApiTest {
    private val http = FakeHttp()
    private val api = PlacesApi(http) { "de" }
    private val dom = Place(
        id = "osm:way:4532022", name = "Kölner Dom", lngLat = LngLat(6.9583, 50.9413),
        category = "tourism=attraction", tags = mapOf("wikidata" to "Q4176", "wikipedia" to "de:Kölner Dom"),
    )

    @Test
    fun `asks for the photos and the description of a place by what OpenStreetMap links to`() = runTest {
        http.on("/api/places/v1/media") {
            ok(
                """{"photos":[{"kind":"photo","source":"Wikimedia Commons","sourceUrl":"https://commons.wikimedia.org/wiki/File:Dom.jpg",
                "author":"A. Author","license":"CC BY-SA 3.0","url":"/api/places/v1/image/abc?src=x","smallUrl":"/api/places/v1/image/def?src=y"}],
                "description":{"text":"Der Kölner Dom ist eine Kirche.","source":"Wikipedia","url":"https://de.wikipedia.org/wiki/K%C3%B6lner_Dom","license":"CC BY-SA 4.0"}}""",
            )
        }
        val media = api.media(dom)!!
        assertEquals("/api/places/v1/image/def?src=y", media.photos.single().smallUrl)
        assertEquals("A. Author", media.photos.single().author)
        assertEquals("Wikipedia", media.description!!.source)
        val asked = http.to("/api/places/v1/media").single().query.toMap()
        assertEquals("50.941300", asked["lat"])
        assertEquals("6.958300", asked["lon"])
        assertEquals("de", asked["lang"])
        assertEquals("Q4176", asked["wikidata"])
        assertEquals("de:Kölner Dom", asked["wikipedia"])
        assertNull(asked["image"])
    }

    @Test
    fun `takes only images of our own proxy and pages over https`() = runTest {
        http.on("/api/places/v1/media") {
            ok(
                """{"photos":[
                {"url":"https://evil.example/x.jpg","sourceUrl":"https://commons.wikimedia.org/a","source":"Wikimedia Commons"},
                {"url":"/api/places/v1/image/ok","sourceUrl":"javascript:alert(1)","source":"Wikimedia Commons"},
                {"url":"/api/places/v1/image/../../secret","sourceUrl":"https://commons.wikimedia.org/b","source":"Wikimedia Commons"},
                {"url":"/api/places/v1/image/ok","smallUrl":"//evil.example/y.jpg","sourceUrl":"https://commons.wikimedia.org/c","source":"Wikimedia Commons"},
                {"url":"/api/places/v1/image/good","sourceUrl":"https://commons.wikimedia.org/d","source":"Wikimedia Commons"}],
                "description":{"text":"x","source":"Wikipedia","url":"http://insecure.example/","license":""}}""",
            )
        }
        val media = api.media(dom)!!
        assertEquals(listOf("/api/places/v1/image/good"), media.photos.map { it.url })
        assertNull(media.description)
    }

    @Test
    fun `no answer is no media, not an error`() = runTest {
        http.on("/api/places/v1/media") { HttpResponse(502, "") }
        assertNull(api.media(dom))
        http.on("/api/places/v1/media") { throw ApiException("no connection") }
        assertNull(api.media(dom))
        http.on("/api/places/v1/media") { ok("not json") }
        assertNull(api.media(dom))
    }

    @Test
    fun `reads the forecast of the nearest station`() = runTest {
        http.on("/api/places/v1/forecast") {
            ok(
                """{"station":{"name":"KOELN (BOTAN.GART.)","distanceKm":3},"issued":"2026-11-28T09:00:00.000Z",
                "hours":[{"time":"2026-11-28T13:00:00.000Z","tempC":2.5,"sky":"partly","precipMm":0,"windKph":20}],
                "days":[{"date":"2026-11-28","minC":-1.2,"maxC":3.4,"precipMm":0.7,"sky":"snow"}]}""",
            )
        }
        val forecast = api.forecast(LngLat(6.9583, 50.9413))!!
        assertEquals("partly", forecast.hours.first().sky)
        assertEquals(3.4, forecast.days.single().maxC, 0.0)
        assertEquals("50.9413", http.to("/api/places/v1/forecast").single().query.toMap()["lat"])
        // an answer without hours is none
        http.on("/api/places/v1/forecast") { ok("""{"station":{"name":"X","distanceKm":1},"hours":[],"days":[]}""") }
        assertNull(api.forecast(LngLat(6.9583, 50.9413)))
    }

    @Test
    fun `knows a stop of public transport by its tags`() {
        fun place(category: String?, tags: Map<String, String> = emptyMap()) =
            Place(id = "x", name = "x", lngLat = LngLat(0.0, 0.0), category = category, tags = tags)
        assertTrue(isTransitStop(place("railway=station")))
        assertTrue(isTransitStop(place("highway=bus_stop")))
        assertTrue(isTransitStop(place("railway=tram_stop")))
        assertTrue(isTransitStop(place("amenity=cafe", mapOf("public_transport" to "platform"))))
        assertTrue(isTransitStop(place(null, mapOf("public_transport" to "station"))))
        assertFalse(isTransitStop(place("amenity=restaurant")))
        assertFalse(isTransitStop(place(null)))
        assertFalse(isTransitStop(place("railway=level_crossing")))
    }

    @Test
    fun `an image path is one of the image proxy`() {
        assertTrue(isProxiedImage("/api/places/v1/image/6NWG37?src=https%3A%2F%2Fupload.wikimedia.org%2Fx.jpg"))
        assertFalse(isProxiedImage("https://upload.wikimedia.org/x.jpg"))
        assertFalse(isProxiedImage("/api/places/v1/image/../media"))
        assertFalse(isProxiedImage("/api/route/route"))
    }
}
