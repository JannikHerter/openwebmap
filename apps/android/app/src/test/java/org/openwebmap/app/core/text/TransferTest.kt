package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.MAX_SAVED
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace

/** A port of the web app's lib/transfer.test.ts, plus a link the web app made. */
class TransferTest {
    private val places = listOf(
        SavedPlace(Place(id = "n1", name = "Kölner Dom", lngLat = LngLat(6.958, 50.941), osmType = "node", osmId = 1)),
        SavedPlace(Place(id = "pin:6.9,50.9", name = "Home & garden <3", lngLat = LngLat(6.9, 50.9))),
    )

    @Test
    fun `round-trips saved places through the link`() {
        val link = transferLink(places, "https://owm.test")!!
        assertTrue(link.startsWith("https://owm.test/#import="))
        val back = readTransfer(link.substringAfter("#import=")).places
        assertEquals(listOf("Kölner Dom", "Home & garden <3"), back.map { it.place.name })
        assertEquals(LngLat(6.958, 50.941), back[0].place.lngLat)
    }

    @Test
    fun `makes no link of more places than one can carry`() {
        fun many(n: Int, note: String? = null) = List(n) { i ->
            val at = LngLat(6 + i * 7919 % 10007 / 1e4, 50 + i * 6007 % 9973 / 1e4)
            SavedPlace(Place(id = "w$i", name = "Place ${i * 7919 % 10007}", lngLat = at, osmType = "way", osmId = i * 104729L % 1_000_000_000), note = note)
        }
        val link = transferLink(many(1000), "https://owm.test")!!
        assertEquals(1000, readTransfer(link.substringAfter("#import=")).places.size)
        // (few bytes packed, but more than a reader unpacks)
        assertNull(transferLink(many(MAX_SAVED, "x".repeat(1000)), "https://owm.test"))
    }

    @Test
    fun `stays short enough for a QR code for a typical list`() {
        val many = (0 until 20).map { i -> SavedPlace(Place(id = "n$i", name = "Place $i", lngLat = LngLat(6.9 + i / 100.0, 50.9))) }
        assertTrue(transferLink(many, "https://owm.test")!!.length < 1800)
    }

    @Test
    fun `ignores broken input`() {
        assertEquals(emptyList<SavedPlace>(), readTransfer("not base64!").places)
        assertEquals(emptyList<SavedPlace>(), readTransfer("AAAAAAAAAAAAAAAA").places)
        // cut off: no places rather than half of them
        val value = transferLink(places, "https://owm.test")!!.substringAfter("#import=")
        assertEquals(emptyList<SavedPlace>(), readTransfer(value.take(value.length / 2)).places)
    }

    @Test
    fun `reads a link the web app made`() {
        // apps/web/src/lib/transfer.ts's transferLink, with a note, a list and home on the first place
        val web = "vVC7CgIxEOzvK5YUViKKD_SwU0SwsbATi6jrGUiyx96KiPhb_oA_Jhf1iFoKpghhZnZnMucEQMkpR5WCmqCWA-OIrMWNGPKqXtK7B1yoFJYJAMA53N-DQR6IDMmh8EmllTiSz8l4qcQAakPEW-O1RCaP02sMuv16BHSbjUGnVQGr5-tSWedMObKYsCoy99oF89ntaj0yjMnFEahwJetbMehJwsyCjsgxYU0hgWCTv-F6jbYk9uRQvbIlUcL_dvfZ3A-9Tckh1CDTvEUPw_bH75Jy5-UO"
        val back = readTransfer(web).places
        assertEquals(listOf("n1", "pin:6.900000,50.900000"), back.map { it.place.id })
        assertEquals(SavedPlace(places[0].place, PlaceLabel.HOME, note = "Tower", list = "Trip"), back[0])
    }

    @Test
    fun `finds the transfer in a link or a shared text`() {
        assertEquals("abcdefgh123", transferIn("Meine Orte: https://maps.example.org/#import=abcdefgh123"))
        assertEquals("abcdefgh123", transferIn("http://localhost:8080/#map=12/50/6&import=abcdefgh123"))
        assertNull(transferIn("https://maps.example.org/?import=abcdefgh123"))
    }
}
