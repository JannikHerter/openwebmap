package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/** Ports the list operations of apps/web/src/place/saved.test.ts; the recent places are new. */
class SavedTest {
    private val dom = Place(id = "w1", name = "Kölner Dom", lngLat = LngLat(6.958, 50.941))
    private val office = Place(id = "n2", name = "Office", lngLat = LngLat(6.9, 50.9))
    private fun numbered(i: Int) = Place(id = "n$i", name = "P$i", lngLat = LngLat(6.0, 50.0))

    @Test
    fun `two names of one place`() {
        assertTrue(sameName("Kölner Dom", "kölner dom"))
        assertTrue(sameName("Café Reichard", "Cafe-Reichard".replace("e-", "é ")))
        assertTrue(sameName("St. Aposteln", "St Aposteln"))
        // the tram stop beside the café, or nothing at all
        assertFalse(sameName("Café Reichard", "Dom/Hbf"))
        assertFalse(sameName("", ""))
        assertFalse(sameName("Rudolfplatz", "Rudolfplatz 5"))
    }

    @Test
    fun `a label of the map names the place of the index, or not`() {
        assertTrue(namesOnePlace("Rudolfplatz", "Rudolfplatz"))
        assertTrue(namesOnePlace("Tram Rudolfplatz", "Rudolfplatz"))
        assertTrue(namesOnePlace("Starbucks", "Starbucks Coffee"))
        // the business beside the station, a name too short to tell
        assertFalse(namesOnePlace("Köln Hbf", "Starbucks Coffee"))
        assertFalse(namesOnePlace("Café Reichard", "Dom/Hbf"))
        assertFalse(namesOnePlace("Lidl", "Li"))
        assertFalse(namesOnePlace("", "Rudolfplatz"))
    }

    @Test
    fun `a place saved under a provisional id becomes the place it turned out to be`() {
        val tapped = Place(id = "poi:6.958000,50.941000", name = "Kölner Dom", lngLat = LngLat(6.958, 50.941))
        // not saved under its real id yet: the entry is renamed, its label kept
        val renamed = withResolved(listOf(SavedPlace(tapped, PlaceLabel.WORK), SavedPlace(office)), tapped.id, dom)
        assertEquals(listOf(SavedPlace(dom, PlaceLabel.WORK), SavedPlace(office)), renamed)
        // saved already, as work: one entry, still work (the provisional one had no label)
        val merged = withResolved(listOf(SavedPlace(tapped), SavedPlace(dom, PlaceLabel.WORK)), tapped.id, dom)
        assertEquals(listOf(SavedPlace(dom, PlaceLabel.WORK)), merged)
        // saved already without a label, the provisional one as home: home it is
        assertEquals(listOf(SavedPlace(dom, PlaceLabel.HOME)), withResolved(listOf(SavedPlace(tapped, PlaceLabel.HOME), SavedPlace(dom)), tapped.id, dom))
        // nothing saved under the provisional id: nothing changes
        val plain = listOf(SavedPlace(dom))
        assertSame(plain, withResolved(plain, tapped.id, dom))
    }

    @Test
    fun `saves the place, keeps one home and takes the label back on a second tap`() {
        var saved = withLabel(emptyList(), dom, PlaceLabel.HOME)
        assertEquals(listOf(SavedPlace(dom, PlaceLabel.HOME)), saved)
        saved = withLabel(saved, office, PlaceLabel.HOME)
        assertNull(saved.first { it.place.id == "w1" }.label)
        assertEquals(PlaceLabel.HOME, saved.first { it.place.id == "n2" }.label)
        saved = withLabel(saved, office, PlaceLabel.HOME)
        assertFalse(saved.any { it.label != null })
        assertEquals(2, saved.size)
    }

    @Test
    fun `home and work are two labels, and a place can change from one to the other`() {
        var saved = withLabel(emptyList(), dom, PlaceLabel.HOME)
        saved = withLabel(saved, office, PlaceLabel.WORK)
        assertEquals(mapOf("w1" to PlaceLabel.HOME, "n2" to PlaceLabel.WORK), saved.associate { it.place.id to it.label })
        saved = withLabel(saved, office, PlaceLabel.HOME)
        assertEquals(mapOf("w1" to null, "n2" to PlaceLabel.HOME), saved.associate { it.place.id to it.label })
    }

    @Test
    fun `a new place goes first, and one saved already stays where it is`() {
        val saved = withSaved(listOf(SavedPlace(office)), dom)
        assertEquals(listOf("w1", "n2"), saved.map { it.place.id })
        assertSame(saved, withSaved(saved, office.copy(name = "Büro")))
    }

    @Test
    fun `drops the oldest place when full, but never home or work`() {
        val many = List(100) { SavedPlace(numbered(it), if (it == 99) PlaceLabel.WORK else null) }
        val next = withSaved(many, dom)
        assertEquals(100, next.size)
        assertEquals("w1", next[0].place.id)
        assertTrue(next.any { it.label == PlaceLabel.WORK })
        assertFalse(next.any { it.place.id == "n98" })
    }

    @Test
    fun `removes a saved place by its id`() {
        val saved = listOf(SavedPlace(dom, PlaceLabel.HOME), SavedPlace(office))
        assertEquals(listOf(SavedPlace(office)), withoutSaved(saved, "w1"))
        assertEquals(saved, withoutSaved(saved, "unknown"))
    }

    @Test
    fun `a place looked at goes first in the recent ones, each once`() {
        var recent = withRecent(emptyList(), dom)
        recent = withRecent(recent, office)
        assertEquals(listOf(office, dom), recent)
        // again: to the front, with what is known about it now
        val domNow = dom.copy(address = "Domkloster 4, 50667 Köln")
        assertEquals(listOf(domNow, office), withRecent(recent, domNow))
    }

    @Test
    fun `keeps the 20 most recent places, and never the user's own position`() {
        var recent = emptyList<Place>()
        for (i in 0 until 25) recent = withRecent(recent, numbered(i))
        assertEquals(20, recent.size)
        assertEquals("n24", recent.first().id)
        assertEquals("n5", recent.last().id)
        val here = Place(id = "my-location", name = "Your location", lngLat = LngLat(6.9, 50.9), isMyLocation = true)
        assertSame(recent, withRecent(recent, here))
    }
}
