package org.openwebmap.app.core.api

import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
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
                "description":{"text":"Der Kölner Dom ist eine Kirche.","source":"Wikipedia","url":"https://de.wikipedia.org/wiki/K%C3%B6lner_Dom","license":"CC BY-SA 4.0","lang":"de"}}""",
            )
        }
        val media = api.media(dom)!!
        assertEquals("/api/places/v1/image/def?src=y", media.photos.single().smallUrl)
        assertEquals("A. Author", media.photos.single().author)
        assertEquals("Wikipedia", media.description!!.source)
        assertEquals("de", media.description!!.lang)
        val asked = http.to("/api/places/v1/media").single().query.toMap()
        assertEquals("50.941300", asked["lat"])
        assertEquals("6.958300", asked["lon"])
        assertEquals("de", asked["lang"])
        assertEquals("Q4176", asked["wikidata"])
        assertEquals("de:Kölner Dom", asked["wikipedia"])
        assertEquals("Kölner Dom", asked["name"])
        assertNull(asked["image"])
    }

    @Test
    fun `sends the picture ids of the panoramax tags and both names`() = runTest {
        http.on("/api/places/v1/media") { ok("""{"photos":[]}""") }
        api.media(
            dom.copy(
                name = "Cologne Cathedral",
                tags = mapOf(
                    "name" to "Kölner Dom",
                    "panoramax:0" to "23fcbc7d-07cf-47c7-9764-96ac6b206d90",
                    "panoramax" to "67ab28c4-7150-4f7b-8a3e-c4020f33aaef",
                ),
            ),
        )
        val asked = http.to("/api/places/v1/media").single().query.toMap()
        assertEquals("Cologne Cathedral / Kölner Dom", asked["name"])
        // the numbered keys MapComplete adds too, the plain one first
        assertEquals("67ab28c4-7150-4f7b-8a3e-c4020f33aaef;23fcbc7d-07cf-47c7-9764-96ac6b206d90", asked["panoramax"])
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
        val query = http.to("/api/places/v1/forecast").single().query.toMap()
        assertEquals("50.9413", query["lat"])
        // the publishers the card credits; an older server names none: DWD
        assertEquals("dwd,metno", query["sources"])
        assertEquals("dwd", forecast.source)
        // far from every station
        http.on("/api/places/v1/forecast") {
            ok("""{"source":"metno","issued":"2026-12-23T11:19:01.000Z","hours":[{"time":"2026-12-23T13:00:00.000Z","tempC":6.8,"sky":"cloudy"}],"days":[]}""")
        }
        assertEquals("metno", api.forecast(LngLat(-1.1069, 40.3441))!!.source)
        // an answer without hours is none
        http.on("/api/places/v1/forecast") { ok("""{"station":{"name":"X","distanceKm":1},"hours":[],"days":[]}""") }
        assertNull(api.forecast(LngLat(6.9583, 50.9413)))
    }

    @Test
    fun `recognises stations and stops from the search index and the basemap`() {
        // the cases of apps/web/src/transit/stops.test.ts
        fun place(category: String?, isPin: Boolean = false) =
            Place(id = "x", name = "x", lngLat = LngLat(0.0, 0.0), category = category, isPin = isPin)
        assertTrue(isTransitStop(place("railway=station")))
        assertTrue(isTransitStop(place("public_transport=station")))
        assertTrue(isTransitStop(place("highway=bus_stop")))
        assertTrue(isTransitStop(place("railway=tram_stop")))
        // basemap POI kinds are labelled amenity=<kind>
        assertTrue(isTransitStop(place("amenity=train_station")))
        assertTrue(isTransitStop(place("amenity=ferry_terminal")))
        // the station building, which search often finds first (Utrecht Centraal)
        assertTrue(isTransitStop(place("building=train_station")))
        assertTrue(isTransitStop(place("railway=subway_entrance")))
        assertTrue(isTransitStop(place("station=light_rail_station")))

        // other places and dropped pins
        assertFalse(isTransitStop(place("amenity=fuel")))
        assertFalse(isTransitStop(place("amenity=charging_station")))
        assertFalse(isTransitStop(place("building=yes")))
        assertFalse(isTransitStop(place(null)))
        assertFalse(isTransitStop(place("railway=station", isPin = true)))
        assertFalse(isTransitStop(place("railway=level_crossing")))
    }

    @Test
    fun `an image path is one of the image proxy`() {
        assertTrue(isProxiedImage("/api/places/v1/image/6NWG37?src=https%3A%2F%2Fupload.wikimedia.org%2Fx.jpg"))
        assertFalse(isProxiedImage("https://upload.wikimedia.org/x.jpg"))
        assertFalse(isProxiedImage("/api/places/v1/image/../media"))
        // … also not written so that only a server reads it as a way out
        assertFalse(isProxiedImage("/api/places/v1/image/%2e%2e/media"))
        assertFalse(isProxiedImage("/api/places/v1/image/%2E%2E%2Fmedia"))
        assertFalse(isProxiedImage("/api/places/v1/image/x%2f..%2fmedia"))
        assertFalse(isProxiedImage("/api/places/v1/image/..\\media"))
        // a query may hold anything (it is the photo's address, signed)
        assertTrue(isProxiedImage("/api/places/v1/image/6NWG37?src=https%3A%2F%2Fupload.wikimedia.org%2F..%2Fx.jpg"))
        assertFalse(isProxiedImage("/api/route/route"))
    }

    @Test
    fun `weather warnings at points are asked for at four decimals, with the publisher's texts in a language`() = runTest {
        http.on("/api/places/v1/warnings") { ok(org.openwebmap.app.testing.fixture("places/warnings.json")) }
        val warnings = api.warnings(listOf(org.openwebmap.app.core.geo.LngLat(6.95831, 50.94129), org.openwebmap.app.core.geo.LngLat(5.1, 52.09)))!!.warnings
        assertEquals("6.9583,50.9413;5.1000,52.0900", http.to("/api/places/v1/warnings").single().param("points"))
        assertEquals(listOf("severe", "moderate"), warnings.map { it.severity })
        // DWD writes German; KNMI Dutch with an English translation; French has neither
        assertEquals("Amtliche UNWETTERWARNUNG vor ORKANBÖEN", warnings[0].textIn("de")?.headline)
        assertEquals(null, warnings[0].textIn("en"))
        assertEquals("Severe gusts", warnings[1].textIn("en")?.headline)
        assertEquals("Zware windstoten", warnings[1].textIn("nl")?.headline)
        assertEquals(null, warnings[1].textIn("fr"))
        // MeteoAlarm's terms ask for the original: in English, else in the service's language
        val swiss = warnings[1].copy(source = "meteoalarm", lang = "de", instruction = "Drinnen bleiben")
        assertEquals("Severe gusts", swiss.textIn("fr")?.headline)
        assertEquals("Drinnen bleiben", swiss.textIn("de")?.instruction)
        assertEquals("Zware windstoten", swiss.copy(translations = emptyMap()).textIn("fr")?.headline)
        val sources = http.to("/api/places/v1/warnings").single().param("sources")!!.split(",")
        for (source in listOf("meteoalarm", "aemet", "fmi", "dhmz", "anm")) {
            assertTrue(source in sources)
            assertEquals("Severe gusts", swiss.copy(source = source).textIn("fr")?.headline)
        }
        // No points, no request. HTTP errors and older servers leave coverage unknown.
        http.requests.clear()
        assertEquals(WarningsResponse(emptyList()), api.warnings(emptyList()))
        assertTrue(http.requests.isEmpty())
        http.on("/api/places/v1/warnings") { HttpResponse(502, "") }
        assertNull(api.warnings(listOf(dom.lngLat)))
        http.on("/api/places/v1/warnings") { ok("""{"warnings":[]}""") }
        assertEquals(WarningsResponse(emptyList()), api.warnings(listOf(dom.lngLat)))
        http.on("/api/places/v1/warnings") { ok("""{"warnings":[],"coverage":["covered"]}""") }
        assertEquals(listOf("covered"), api.warnings(listOf(dom.lngLat))!!.coverage)
        assertTrue(api.warnings(listOf(dom.lngLat, dom.lngLat))!!.coverage.isEmpty())
    }

    @Test
    fun `the air quality of the nearest station`() = runTest {
        http.on("/api/places/v1/air") { ok(org.openwebmap.app.testing.fixture("places/air-koeln.json")) }
        val air = api.air(dom.lngLat)!!.air!!
        assertEquals("Köln Turiner Straße", air.station)
        assertEquals(listOf("PM2.5", "PM10", "NO2"), air.components.map { it.code })
        assertEquals("%.5f".format(java.util.Locale.ROOT, dom.lngLat.lat), http.to("/api/places/v1/air").single().param("lat"))
        assertEquals("1", http.to("/api/places/v1/air").single().param("eea"))
        assertEquals("1", http.to("/api/places/v1/air").single().param("national"))
        http.on("/api/places/v1/air") { ok("{}") }
        assertEquals(null, api.air(dom.lngLat)!!.air)
        http.on("/api/places/v1/air") { HttpResponse(503, "") }
        assertEquals(null, api.air(dom.lngLat))
    }

    @Test
    fun `EEA observations keep their provisional flag on the card and the map`() = runTest {
        val at = LngLat(5.97694, 49.50504)
        http.on("/api/places/v1/air") { ok("""{"air":{"source":"EEA","provisional":true}}""") }
        http.on("/api/places/v1/air/stations") {
            ok("""{"stations":[{"id":"eea:LU0102A","lon":5.97694,"lat":49.50504,"index":1,"source":"EEA","provisional":true}]}""")
        }
        assertTrue(api.air(at)!!.air!!.provisional)
        assertTrue(api.airStations()!!.single().provisional)
    }

    @Test
    fun `samples a route evenly for its warnings, a short one as it is`() {
        val line = List(500) { org.openwebmap.app.core.geo.LngLat(7.0, 50 + it * 0.001) }
        val samples = samplesAlong(line)
        assertEquals(60, samples.size)
        assertEquals(line.first(), samples.first())
        assertEquals(line.last().lat, samples.last().lat, 1e-9)
        assertEquals(line.take(10), samplesAlong(line.take(10)))
    }

    @Test
    fun `the rain radar's frames, with the latest measured one and the area of the images`() = runTest {
        http.on("/api/places/v1/radar/frames") { ok(org.openwebmap.app.testing.fixture("places/radar-frames.json")) }
        val frames = api.radarFrames()!!
        assertTrue(frames.frames.size > 5)
        assertTrue(frames.frames.any { it.id == frames.now && !it.forecast })
        assertTrue(frames.frames.last().forecast)
        assertEquals(4, frames.bounds.size)
        // no frames, or no area: no radar to show
        http.on("/api/places/v1/radar/frames") { ok("""{"frames":[],"now":"","bounds":[1,2,3,4]}""") }
        assertNull(api.radarFrames())
        http.on("/api/places/v1/radar/frames") { HttpResponse(502, "") }
        assertNull(api.radarFrames())
        // a server with the rest of Europe says where that image is
        assertNull(frames.around)
        http.on("/api/places/v1/radar/frames") { ok("""{"frames":[{"id":"1"}],"now":"1","bounds":[1,2,3,4],"around":{"bounds":[0,1,4,5]}}""") }
        assertEquals(listOf(0.0, 1.0, 4.0, 5.0), api.radarFrames()?.around?.bounds)
        // the image names the products the credit line shows
        val measured = RadarFrame("202612111500")
        val radar = "https://example.org/api/places/v1/radar"
        assertEquals("$radar/202612111500/image?sources=meteoswiss,geosphere,opera", radarImageUrl("https://example.org", measured))
        assertEquals("$radar/202612111500/around?sources=opera,dpc", radarAroundUrl("https://example.org", measured))
        // a forecast has another address than the measurement of the same time later
        val forecast = measured.copy(forecast = true)
        assertEquals("$radar/202612111500/image?forecast=1&sources=meteoswiss,geosphere,opera", radarImageUrl("https://example.org", forecast))
        assertEquals("$radar/forecast/around?sources=opera", radarAroundUrl("https://example.org", forecast))
    }

    @Test
    fun `indicative outdoor observations stay unindexed and keep their contributor`() = runTest {
        http.on("/api/places/v1/air/stations") {
            ok("""{"stations":[],"sensors":[{"id":"airgradient:12","monitorId":12,"contributor":"Example","source":"AirGradient","license":"CC BY-SA 4.0","lon":44.5,"lat":40.2,"components":[{"code":"PM2.5","value":12.3,"unit":"µg/m³"}]}]}""")
        }
        val sensor = org.openwebmap.app.core.model.mapAirStations(api.airStations()!!).single()
        assertEquals("1", http.to("/api/places/v1/air/stations").single().param("sensors"))
        assertNull(sensor.index)
        assertEquals(12L, sensor.monitorId)
        assertEquals("Example", sensor.contributor)
        assertEquals("CC BY-SA 4.0", sensor.license)
        assertEquals("PM2.5", sensor.components.single().code)
    }

    @Test
    fun `the air quality layer's stations, German and Belgian`() = runTest {
        http.on("/api/places/v1/air/stations") { ok(org.openwebmap.app.testing.fixture("places/air-stations.json")) }
        val stations = api.airStations()!!
        assertEquals(listOf("uba:42", "uba:43", "ircel:1744"), stations.map { it.id })
        val cottbus = stations.first()
        assertEquals(14.328, cottbus.lon, 1e-9)
        assertEquals(1, cottbus.index)
        assertEquals("NO2", cottbus.components.last().code)
        assertEquals("IRCEL-CELINE", stations.last().source)
        assertEquals("1", http.to("/api/places/v1/air/stations").single().param("eea"))
        assertEquals("1", http.to("/api/places/v1/air/stations").single().param("national"))
        // no answer: nothing to show, not an empty map
        http.on("/api/places/v1/air/stations") { HttpResponse(502, "") }
        assertNull(api.airStations())
    }

    @Test
    fun `the full card and row use the gateway that supplied the place`() = runTest {
        val source = "https://first.example/maps"
        http.serverUrl = "https://second.example"
        val path = "/api/places/v1/media"
        http.on(path) { ok("""{"summary":"Cathedral"}""") }
        assertEquals("Cathedral", api.media(dom, source) { error("200 is final") }?.summary)
        assertEquals("Cathedral", api.rowMedia(dom.tags, source)?.summary)
        assertEquals(listOf(source, source), http.to(path).map { it.server })
        assertEquals(listOf(true, false), http.to(path).map { it.preferAsync })
    }

    @Test
    fun `a 202 publishes checked media before one plain GET for the same gallery`() = runTest {
        val path = "/api/places/v1/media"
        val server = "https://maps.example/maps"
        val photo = """{"url":"/api/places/v1/image/a","smallUrl":"/api/places/v1/image/b","sourceUrl":"https://commons.wikimedia.org/a",
            "author":"A. Author","license":"CC BY-SA 4.0","source":"Wikimedia Commons","via":"wikidata"}"""
        val bad = """{"url":"https://other.example/x","sourceUrl":"https://commons.wikimedia.org/x"}"""
        val text = """{"text":"Cathedral","url":"https://de.wikipedia.org/wiki/Dom","source":"Wikipedia","license":"CC BY-SA 4.0"}"""
        val extra = """{"url":"/api/places/v1/image/c","sourceUrl":"https://commons.wikimedia.org/c","via":"depicts"}"""
        var partial: PlaceMedia? = null
        http.on(path) {
            if (it.preferAsync) HttpResponse(202, """{"pending":true,"photos":[$photo,$bad],"description":$text}""")
            else {
                assertEquals("A. Author", partial?.photos?.single()?.author)
                assertEquals("Cathedral", partial?.description?.text)
                ok("""{"photos":[$photo,$extra,$bad],"description":$text,"travel":{"text":"Visit","url":"https://en.wikivoyage.org/wiki/Cologne"}}""")
            }
        }
        val full = api.media(dom, server) { partial = it }!!
        assertEquals(listOf(true, false), http.to(path).map { it.preferAsync })
        assertEquals(listOf(server, server), http.to(path).map { it.server })
        assertEquals(http.to(path).first().query, http.to(path).last().query)
        assertEquals(partial?.photos?.single(), full.photos.first())
        assertEquals(listOf("wikidata", "depicts"), full.photos.map { it.via })
        assertEquals(partial?.description, full.description)
        assertEquals("Visit", full.travel?.text)
    }

    @Test
    fun `a failed follow-up is asked once more after a pause`() = runTest {
        val path = "/api/places/v1/media"
        var plain = 0
        http.on(path) {
            when {
                it.preferAsync -> HttpResponse(202, """{"pending":true,"photos":[{"url":"/api/places/v1/image/a","sourceUrl":"https://commons.wikimedia.org/a"}]}""")
                plain++ == 0 -> HttpResponse(503, "")
                else -> ok("""{"photos":[{"url":"/api/places/v1/image/a","sourceUrl":"https://commons.wikimedia.org/a"}],
                    "travel":{"text":"Visit","url":"https://en.wikivoyage.org/wiki/Cologne"}}""")
            }
        }
        assertEquals("Visit", api.media(dom) { }?.travel?.text)
        assertEquals(listOf(true, false, false), http.to(path).map { it.preferAsync })
        assertEquals(2_000L, testScheduler.currentTime)
    }

    @Test
    fun `a lost follow-up keeps confirmed text and a closed card never starts it`() = runTest {
        val path = "/api/places/v1/media"
        http.on(path) {
            if (!it.preferAsync) throw ApiException("offline")
            HttpResponse(202, """{"pending":true,"photos":[],"description":{"text":"Dom","url":"https://de.wikipedia.org/wiki/Dom"}}""")
        }
        assertEquals("Dom", api.media(dom) { }?.description?.text)
        val closing = launch { api.media(dom) { cancel() } }
        closing.join()
        assertTrue(closing.isCancelled)
        assertEquals(listOf(true, false, false, true), http.to(path).map { it.preferAsync })
    }

    @Test
    fun `a list row asks briefly and takes the first photo's thumbnail, its credit and Wikidata's line`() = runTest {
        http.on("/api/places/v1/media") {
            ok(
                """{"photos":[
                {"kind":"photo","url":"/api/places/v1/image/a","sourceUrl":"https://commons.wikimedia.org/a","source":"Wikimedia Commons"},
                {"kind":"photo","url":"/api/places/v1/image/b","thumbUrl":"https://evil.example/t.jpg","sourceUrl":"https://commons.wikimedia.org/b","source":"Wikimedia Commons"},
                {"kind":"photo","url":"/api/places/v1/image/c","thumbUrl":"/api/places/v1/image/c120","author":"A. Author","license":"CC BY-SA 4.0","sourceUrl":"https://commons.wikimedia.org/c","source":"Wikimedia Commons"}],
                "summary":"Cathedral in Cologne"}""",
            )
        }
        val row = api.rowMedia(dom.tags)!!
        assertEquals("/api/places/v1/image/c120", row.thumb)
        assertEquals("© A. Author · CC BY-SA 4.0 · Wikimedia Commons", row.credit)
        assertEquals("Cathedral in Cologne", row.summary)
        assertEquals("https://commons.wikimedia.org/c", row.sourceUrl)
        val asked = http.to("/api/places/v1/media").single().query.toMap()
        assertEquals("1", asked["brief"])
        assertEquals("Q4176", asked["wikidata"])
        assertNull(asked["lat"])
    }

    @Test
    fun `a row with neither a thumbnail nor a line gets an empty answer, a failure none`() = runTest {
        http.on("/api/places/v1/media") { ok("""{"photos":[{"kind":"street","url":"/api/places/v1/image/s","thumbUrl":"/api/places/v1/image/s1"}]}""") }
        assertTrue(api.rowMedia(dom.tags)!!.isEmpty)
        http.on("/api/places/v1/media") { HttpResponse(502, "") }
        assertNull(api.rowMedia(dom.tags))
    }

    @Test
    fun `a row asks without a brand's item, shows only creditable photos and keeps nothing incomplete`() = runTest {
        http.on("/api/places/v1/media") {
            ok(
                """{"photos":[
                {"kind":"photo","url":"/api/places/v1/image/a","thumbUrl":"/api/places/v1/image/a1","license":"CC BY-SA 3.0","sourceUrl":"https://commons.wikimedia.org/a","source":"Wikimedia Commons"},
                {"kind":"photo","url":"/api/places/v1/image/b","thumbUrl":"/api/places/v1/image/b1","license":"Public domain","sourceUrl":"https://commons.wikimedia.org/b","source":"Wikimedia Commons"}],
                "incomplete":true}""",
            )
        }
        val row = api.rowMedia(mapOf("brand" to "McDonald's", "wikidata" to "Q38076", "image" to "File:x.jpg"))!!
        // the first has no author: the second, in the public domain, needs none
        assertEquals("/api/places/v1/image/b1", row.thumb)
        assertEquals("Public domain · Wikimedia Commons", row.credit)
        assertTrue(row.incomplete)
        val asked = http.to("/api/places/v1/media").single().query.toMap()
        assertNull(asked["wikidata"])
        assertEquals("File:x.jpg", asked["image"])
    }

    @Test
    fun `a row shows Creative Commons and public domain photos, not GFDL-only ones`() {
        fun photo(license: String?, author: String? = "A") = PlacePhoto(kind = "photo", url = "/x", license = license, author = author)
        assertTrue(creditable(photo("CC BY-SA 3.0")))
        assertTrue(creditable(photo("CC-BY-SA-4.0")))
        assertTrue(creditable(photo(" CC0", author = null)))
        assertTrue(creditable(photo("Public domain", author = null)))
        assertFalse(creditable(photo("CC BY-SA 3.0", author = null)))
        assertFalse(creditable(photo(null)))
        // GFDL-only asks for the licence text, more than a row's credit gives
        assertFalse(creditable(photo("GFDL")))
        assertFalse(creditable(photo("GFDL 1.2")))
    }

    @Test
    fun `credits a photo without a copyright sign in the public domain`() {
        assertEquals("© A · CC BY 4.0 · Wikimedia Commons", photoCredit("A", "CC BY 4.0", "Wikimedia Commons"))
        assertEquals("Public domain · Wikimedia Commons", photoCredit(null, "Public domain", "Wikimedia Commons"))
        assertEquals("CC0 · Wikimedia Commons", photoCredit(null, "CC0", "Wikimedia Commons"))
    }
}
