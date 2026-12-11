package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

/** The credit line of the aerial photos in view (web: LayersPanel.tsx `ImageryCredit`). */
class ImagerySourcesTest {
    private val http = FakeHttp()
    private val box = BBox(6.9123, 50.9, 7.0456, 50.98)

    @Test
    fun `names the publishers of the photos in view, asked by the view rounded`() = runTest {
        http.on("/api/places/v1/imagery/sources") {
            ok("""{"sources":[{"id":"nrw","name":"Geobasis NRW","attribution":"© Geobasis NRW","license":"dl-de/zero-2-0","url":"x"},{"id":"pdok","attribution":"Beeldmateriaal.nl"}],"minZoom":10,"maxZoom":19}""")
        }
        assertEquals(ImageryNote.Credit(listOf("© Geobasis NRW", "Beeldmateriaal.nl")), imageryNote(http, box, 14.7))
        val asked = http.to("/api/places/v1/imagery/sources").single()
        assertEquals("6.91,50.90,7.05,50.98", asked.param("bbox"))
        assertEquals("14", asked.param("zoom"))
        assertNull(asked.param("tilted"))
    }

    @Test
    fun `a tilted view says so, it mixes tile zooms`() = runTest {
        http.on("/api/places/v1/imagery/sources") { ok("""{"sources":[{"id":"eu-s2","attribution":"Copernicus"}],"minZoom":5,"maxZoom":19}""") }
        assertEquals(ImageryNote.Credit(listOf("Copernicus")), imageryNote(http, box, 14.7, tilted = true))
        assertEquals("1", http.to("/api/places/v1/imagery/sources").single().param("tilted"))
    }

    @Test
    fun `too far out, none in this area, or no answer`() = runTest {
        http.on("/api/places/v1/imagery/sources") { ok("""{"sources":[{"id":"nrw","attribution":"© Geobasis NRW"}],"minZoom":10,"maxZoom":19}""") }
        assertEquals(ImageryNote.ZoomIn, imageryNote(http, box, 9.5))
        http.on("/api/places/v1/imagery/sources") { ok("""{"sources":[],"minZoom":10,"maxZoom":19}""") }
        assertEquals(ImageryNote.NoneHere, imageryNote(http, box, 12.0))
        http.on("/api/places/v1/imagery/sources") { HttpResponse(502, "") }
        assertNull(imageryNote(http, box, 12.0))
        http.on("/api/places/v1/imagery/sources") { throw ApiException("offline") }
        assertNull(imageryNote(http, box, 12.0))
    }

    @Test
    fun `below the imagery's zoom the area isn't asked about`() = runTest {
        http.on("/api/places/v1/imagery/sources") { ok("""{"sources":[],"minZoom":5,"maxZoom":19}""") }
        assertEquals(ImageryNote.ZoomIn, imageryNote(http, box, 4.9))
        assertEquals(emptyList<Any>(), http.to("/api/places/v1/imagery/sources"))
    }
}
