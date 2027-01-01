package org.openwebmap.app.core.api

import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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
    fun `local colours credit the coarse survey even when the street rounds to a point`() = runTest {
        val street = BBox(6.9572, 50.941, 6.9576, 50.943)
        assertEquals(ImageryNote.ZoomIn, imageryNote(http, street, 16.4, ground = true))
        http.on("/api/places/v1/imagery/sources") { ok("""{"sources":[{"id":"eu-s2","attribution":"Copernicus"}]}""") }
        val notes = imageryNotes(http, street, 19.2, tilted = true, ground = true).toList()
        assertEquals(listOf(ImageryNote.Credit(listOf("Copernicus"))), notes)
        val asked = http.to("/api/places/v1/imagery/sources").single()
        assertEquals("6.95,50.94,6.96,50.95", asked.param("bbox"))
        assertEquals("14", asked.param("zoom"))
        assertEquals("1", asked.param("ground"))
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
        assertEquals(ImageryNote.Unknown, imageryNote(http, box, 12.0))
        http.on("/api/places/v1/imagery/sources") { throw ApiException("offline") }
        assertEquals(ImageryNote.Unknown, imageryNote(http, box, 12.0))
    }

    @Test
    fun `a failed request is made again until one works`() = runTest {
        var fails = 2
        http.on("/api/places/v1/imagery/sources") {
            if (fails-- > 0) HttpResponse(502, "") else ok("""{"sources":[{"id":"nrw","attribution":"© Geobasis NRW"}],"minZoom":5}""")
        }
        assertEquals(
            listOf(ImageryNote.Unknown, ImageryNote.Unknown, ImageryNote.Credit(listOf("© Geobasis NRW"))),
            imageryNotes(http, box, 12.0).toList(),
        )
        assertEquals(300L + 2_000 + 4_000, currentTime)
        // … but not for ever
        http.on("/api/places/v1/imagery/sources") { HttpResponse(502, "") }
        assertEquals(6, imageryNotes(http, box, 12.0).toList().size)
    }

    @Test
    fun `the credit line comes back for a publisher it has not named for its full time`() {
        val nl = ImageryNote.Credit(listOf("PDOK"))
        val both = ImageryNote.Credit(listOf("PDOK", "Land NRW"))
        var line = CreditLine().inView(nl)
        assertTrue(line.shown)
        line = line.stood(nl)
        assertFalse(line.inView(nl).shown)
        // across the border: the new one stays while the map goes back and forth
        line = line.inView(both)
        assertTrue(line.shown)
        line = line.inView(nl)
        assertTrue(line.shown)
        // it left the view too early to count as named
        line = line.stood(nl)
        assertFalse(line.inView(nl).shown)
        assertTrue(line.inView(both).shown)
        line = line.inView(both).stood(both)
        // the same in another order, one of them, and none
        for (note in listOf(ImageryNote.Credit(listOf("Land NRW", "PDOK")), nl, ImageryNote.NoneHere, ImageryNote.ZoomIn, null)) {
            assertFalse("$note", line.inView(note).shown)
        }
    }

    @Test
    fun `the general line stands once for every outage`() {
        val nl = ImageryNote.Credit(listOf("PDOK"))
        var line = CreditLine().inView(ImageryNote.Unknown)
        assertTrue(line.shown)
        line = line.stood(ImageryNote.Unknown)
        // the retries of the same outage fail too
        assertFalse(line.inView(ImageryNote.Unknown).shown)
        // it gives way to the publisher
        line = line.inView(nl)
        assertTrue(line.shown)
        line = line.stood(nl)
        assertFalse(line.inView(nl).shown)
        // the next outage
        line = line.inView(ImageryNote.Unknown)
        assertTrue(line.shown)
        line = line.stood(ImageryNote.Unknown)
        // a publisher named before the outage doesn't come back after it
        assertFalse(line.inView(nl).shown)
    }

    @Test
    fun `below the imagery's zoom the area isn't asked about`() = runTest {
        http.on("/api/places/v1/imagery/sources") { ok("""{"sources":[],"minZoom":5,"maxZoom":19}""") }
        assertEquals(ImageryNote.ZoomIn, imageryNote(http, box, 4.9))
        assertEquals(emptyList<Any>(), http.to("/api/places/v1/imagery/sources"))
    }
}
