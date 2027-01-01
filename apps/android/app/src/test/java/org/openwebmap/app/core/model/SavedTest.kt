package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.importer.parsePlaces
import org.openwebmap.app.core.text.mergePlaces
import org.openwebmap.app.core.text.placeLink
import org.openwebmap.app.core.text.placeLinkIn
import org.openwebmap.app.core.text.toGeoJSON

/** Ports the list operations of apps/web/src/place/saved.test.ts; the recent places are new. */
class SavedTest {
    private val dom = Place(id = "w1", name = "Kölner Dom", lngLat = LngLat(6.958, 50.941))
    private val office = Place(id = "n2", name = "Office", lngLat = LngLat(6.9, 50.9))
    private fun numbered(i: Int) = Place(id = "n$i", name = "P$i", lngLat = LngLat(6.0, 50.0))

    @Test
    fun `a place saved from search stays saved through its link and after restoring a backup`() {
        val found = dom.copy(id = "W1", osmType = "way", osmId = 1)
        val link = placeLinkIn(placeLink("https://maps.example.org", found))!!.place
        val mine = listOf(SavedPlace(found, note = "South tower", list = "Trip"))
        val restored = mergePlaces(emptyList(), parsePlaces(toGeoJSON(mine))).saved
        assertSame(mine, withSaved(mine, link))
        assertSame(restored, withSaved(restored, found))
        assertEquals(mine.single().copy(label = PlaceLabel.HOME), withLabel(mine, link, PlaceLabel.HOME)!!.single())
        assertEquals(restored.single().copy(ownLabel = "Tower"), withOwnLabel(restored, found, "Tower")!!.single())
        val again = withSaved(emptyList(), link)!!
        assertEquals(listOf(mine.single().copy(place = link)), withUndone(again, mine, emptyList()))
    }

    @Test
    fun `a matching OSM object keeps its stored id and old duplicates stay separately editable`() {
        val link = SavedPlace(dom.copy(osmType = "way", osmId = 1), note = "Meet here")
        val search = SavedPlace(link.place.copy(id = "W1"), note = "Other note")
        val saved = listOf(link)
        val pin = SavedPlace(dom.copy(id = "pin:6.958,50.941"), list = "Trip")
        assertEquals(listOf(link.copy(list = "Trip")), withResolved(saved + pin, pin.place.id, search.place))
        assertSame(saved, withResolved(saved, link.place.id, search.place))
        assertEquals(listOf(link, search.copy(ownLabel = "Tower")), withOwnLabel(saved + search, search.place, "Tower"))
        assertEquals(saved + search, withUndone(saved, saved + search, saved))
        // Same coordinates, even the same number on another kind of OSM object.
        val node = dom.copy(id = "N1", osmType = "node", osmId = 1)
        assertEquals(listOf(SavedPlace(node), link), withSaved(saved, node))
        assertEquals(listOf(SavedPlace(pin.place), link), withSaved(saved, pin.place))
        val kiosk = pin.place.copy(id = "poi:Kiosk", name = "Kiosk")
        assertEquals(listOf(SavedPlace(kiosk), pin), withSaved(listOf(pin), kiosk))
    }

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
    fun `a tapped label is the place of the index that names it, close by and of its sort`() {
        fun tapped(name: String, kind: String? = null) =
            Place(id = "poi:$name", name = name, lngLat = LngLat(6.9405, 50.9366), category = kind?.let { "amenity=$it" })
        val stop = Place(id = "n1", name = "Rudolfplatz", lngLat = LngLat(6.9406, 50.93655), category = "railway=tram_stop")
        val square = Place(id = "w2", name = "Rudolfplatz", lngLat = LngLat(6.9404, 50.9367), category = "place=square")
        val cafe = Place(id = "n3", name = "Café Reichard", lngLat = LngLat(6.9407, 50.9366), category = "amenity=cafe")
        val far = Place(id = "n4", name = "Rudolfplatz", lngLat = LngLat(6.96, 50.95), category = "railway=tram_stop")
        assertEquals(stop, resolveTapped("Tram Rudolfplatz", tapped("Tram Rudolfplatz"), listOf(cafe, stop)))
        // a station: not the square of its name, ranked first
        assertEquals(stop, resolveTapped("Rudolfplatz", tapped("Rudolfplatz", "tram_stop"), listOf(square, stop)))
        // a café whose name holds the stop's: not the stop
        assertNull(resolveTapped("Café am Rudolfplatz", tapped("Café am Rudolfplatz", "cafe"), listOf(stop)))
        assertNull(resolveTapped("Rudolfplatz", tapped("Rudolfplatz"), listOf(far)))
        assertNull(resolveTapped("Kölner Dom", tapped("Kölner Dom"), listOf(cafe)))
        // a park is no café named after it
        val park = tapped("Volksgarten", "park")
        val volksgartenCafe = Place(id = "n5", name = "Volksgarten Café", lngLat = LngLat(6.9406, 50.9366), category = "amenity=cafe")
        assertNull(resolveTapped("Volksgarten", park, listOf(volksgartenCafe)))
        assertEquals("w9", resolveTapped("Volksgarten", park, listOf(volksgartenCafe, Place(id = "w9", name = "Volksgarten", lngLat = LngLat(6.9404, 50.9366), category = "leisure=park")))?.id)
        // the same name is the place, whatever sort each side gives it (a castle that is a museum)
        val castle = Place(id = "w7", name = "Burg Satzvey", lngLat = LngLat(6.9406, 50.9366), category = "historic=castle")
        assertEquals(castle, resolveTapped("Burg Satzvey", tapped("Burg Satzvey", "museum"), listOf(castle)))
        // two branches of one name, the other one saved 100 m away: not that one
        val branchA = Place(id = "n10", name = "Café Reichard", lngLat = LngLat(6.9405 + 100 / 70_000.0, 50.9366), category = "amenity=cafe")
        assertNull(savedTapped("Café Reichard", tapped("Café Reichard", "cafe"), listOf(branchA)))
        // … nor is it the index's answer of only that branch (the card, and a bookmark, stay)
        assertNull(resolveTapped("Café Reichard", tapped("Café Reichard", "cafe"), listOf(branchA)))
        // two saved within a few metres: the tapped one only by its own id
        val here1 = Place(id = "n11", name = "Kiosk", lngLat = LngLat(6.9405, 50.9366))
        val here2 = Place(id = "n12", name = "Kiosk", lngLat = LngLat(6.94052, 50.9366))
        assertNull(savedTapped("Kiosk", tapped("Kiosk"), listOf(here1, here2)))
        // the index lists a branch 100 m away before the one at the tap: the nearer one
        val atTap = Place(id = "n13", name = "Café Reichard", lngLat = LngLat(6.94052, 50.9366), category = "amenity=cafe")
        assertEquals(atTap, resolveTapped("Café Reichard", tapped("Café Reichard", "cafe"), listOf(branchA, atTap)))
        // two of the name about as near: no telling which
        val other = Place(id = "n14", name = "Café Reichard", lngLat = LngLat(6.94048, 50.9366), category = "amenity=cafe")
        assertNull(resolveTapped("Café Reichard", tapped("Café Reichard", "cafe"), listOf(atTap, other)))
        // a large place: its saved point 80 m from its label is still it
        val savedPark = Place(id = "w20", name = "Volksgarten", lngLat = LngLat(6.9405 + 80 / 70_000.0, 50.9366), category = "leisure=park")
        assertEquals(savedPark, savedTapped("Volksgarten", tapped("Volksgarten", "park"), listOf(savedPark)))
        // … and so is the index's answer of it; a café of a name 40 m away is not the tapped one
        assertEquals(savedPark, resolveTapped("Volksgarten", tapped("Volksgarten", "park"), listOf(savedPark)))
        val cafe40 = Place(id = "n28", name = "Café Reichard", lngLat = LngLat(6.9405 + 40 / 70_000.0, 50.9366), category = "amenity=cafe")
        assertNull(resolveTapped("Café Reichard", tapped("Café Reichard", "cafe"), listOf(cafe40)))
        // the stop of one direction saved, the other one tapped across the street (18 m)
        val northbound = Place(id = "n25", name = "Neumarkt", lngLat = LngLat(6.9405, 50.9366 + 18 / 110_540.0), category = "highway=bus_stop")
        assertNull(savedTapped("Neumarkt", tapped("Neumarkt", "bus_stop"), listOf(northbound)))
        // … nor the index's answer of only that stop
        assertNull(resolveTapped("Neumarkt", tapped("Neumarkt", "bus_stop"), listOf(northbound)))
        // a bus station (often an area) saved 25 m from its label: still it
        val zob = Place(id = "w26", name = "ZOB", lngLat = LngLat(6.9405, 50.9366 + 25 / 110_540.0), category = "amenity=bus_station")
        assertEquals(zob, savedTapped("ZOB", tapped("ZOB", "bus_station"), listOf(zob)))
        assertEquals(zob, resolveTapped("ZOB", tapped("ZOB", "bus_station"), listOf(zob)))
        // … and a ferry terminal saved 50 m from it (offline: no answer of the index)
        val ferry = Place(id = "w27", name = "Fähre Mülheim", lngLat = LngLat(6.9405, 50.9366 + 50 / 110_540.0), category = "amenity=ferry_terminal")
        assertEquals(ferry, savedTapped("Fähre Mülheim", tapped("Fähre Mülheim", "ferry_terminal"), listOf(ferry)))
        val atStop = northbound.copy(lngLat = LngLat(6.9405, 50.9366 + 4 / 110_540.0))
        assertEquals(atStop, savedTapped("Neumarkt", tapped("Neumarkt", "bus_stop"), listOf(atStop)))
        // a station and its bus stop of one name, both saved: the one of the tapped sort
        val hbf = Place(id = "n21", name = "Köln Hbf", lngLat = LngLat(6.9406, 50.9366), category = "railway=station")
        val hbfBus = Place(id = "n22", name = "Köln Hbf", lngLat = LngLat(6.9404, 50.9366), category = "highway=bus_stop")
        assertEquals(hbfBus, savedTapped("Köln Hbf", tapped("Köln Hbf", "bus_stop"), listOf(hbf, hbfBus)))
        // only one of the two saved: the other tapped is not it (station for a bus stop, or the other way round)
        assertNull(savedTapped("Köln Hbf", tapped("Köln Hbf", "bus_stop"), listOf(hbf)))
        assertNull(savedTapped("Köln Hbf", tapped("Köln Hbf", "station"), listOf(hbfBus.copy(lngLat = LngLat(6.9405 + 100 / 70_000.0, 50.9366)))))
        assertEquals(hbf, savedTapped("Köln Hbf", tapped("Köln Hbf", "station"), listOf(hbf)))
        // the index's answer: a tapped bus stop is not the rail station of its name
        assertNull(resolveTapped("Köln Hbf", tapped("Köln Hbf", "bus_stop"), listOf(hbf)))
        assertEquals(hbfBus, resolveTapped("Köln Hbf", tapped("Köln Hbf", "bus_stop"), listOf(hbf, hbfBus)))
        // public_transport=station is any station (a bus station too): not surely rail
        val busStation = hbfBus.copy(id = "n24", category = "public_transport=station")
        assertEquals(busStation, savedTapped("Köln Hbf", tapped("Köln Hbf", "bus_station"), listOf(busStation)))
        // a bus stop saved with its platform tag (as many are): still the bus stop tapped
        val platform = hbfBus.copy(id = "n23", category = "public_transport=platform")
        assertEquals(platform, savedTapped("Köln Hbf", tapped("Köln Hbf", "bus_stop"), listOf(platform)))
        // a place saved already is found among the saved ones, with no search at all
        val saved = Place(id = "n6", name = "Café Reichard", lngLat = LngLat(6.9405, 50.9367), category = "amenity=cafe")
        assertEquals(saved, savedTapped("Café Reichard", tapped("Café Reichard", "cafe"), listOf(saved)))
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
        // the note and list go with it, also into an entry saved already
        assertEquals(
            listOf(SavedPlace(dom, PlaceLabel.HOME, note = "Meet here", list = "Trip")),
            withResolved(listOf(SavedPlace(tapped, PlaceLabel.WORK, note = "Meet here", list = "Trip"), SavedPlace(dom, PlaceLabel.HOME)), tapped.id, dom),
        )
        // nothing saved under the provisional id: nothing changes
        val plain = listOf(SavedPlace(dom))
        assertSame(plain, withResolved(plain, tapped.id, dom))
    }

    @Test
    fun `trims a note, and empty text removes it`() {
        val saved = withNote(listOf(SavedPlace(dom), SavedPlace(office)), "w1", "  Tower closes at 5  ")
        assertEquals(listOf(SavedPlace(dom, note = "Tower closes at 5"), SavedPlace(office)), saved)
        assertEquals(listOf(SavedPlace(dom), SavedPlace(office)), withNote(saved, "w1", " "))
        assertSame(saved, withNote(saved, "w1", "Tower closes at 5"))
    }

    @Test
    fun `gives a place one label, home, work or the user's own`() {
        var saved = withOwnLabel(emptyList(), office, " 🏋️  Gym ")!!
        assertEquals(listOf(SavedPlace(office, ownLabel = "🏋️ Gym")), saved)
        saved = withLabel(saved, office, PlaceLabel.WORK)!!
        assertEquals(listOf(SavedPlace(office, PlaceLabel.WORK)), saved)
        saved = withOwnLabel(saved, office, "Gym")!!
        assertEquals(listOf(SavedPlace(office, ownLabel = "Gym")), saved)
        assertEquals(listOf(SavedPlace(office)), withOwnLabel(saved, office, ""))
        // nothing typed for a place that isn't saved: not saved for it
        assertEquals(emptyList<SavedPlace>(), withOwnLabel(emptyList(), office, " "))
    }

    @Test
    fun `saves the place, keeps one home and takes the label back on a second tap`() {
        var saved = withLabel(emptyList(), dom, PlaceLabel.HOME)!!
        assertEquals(listOf(SavedPlace(dom, PlaceLabel.HOME)), saved)
        saved = withLabel(saved, office, PlaceLabel.HOME)!!
        assertNull(saved.first { it.place.id == "w1" }.label)
        assertEquals(PlaceLabel.HOME, saved.first { it.place.id == "n2" }.label)
        saved = withLabel(saved, office, PlaceLabel.HOME)!!
        assertFalse(saved.any { it.label != null })
        assertEquals(2, saved.size)
    }

    @Test
    fun `home and work are two labels, and a place can change from one to the other`() {
        var saved = withLabel(emptyList(), dom, PlaceLabel.HOME)!!
        saved = withLabel(saved, office, PlaceLabel.WORK)!!
        assertEquals(mapOf("w1" to PlaceLabel.HOME, "n2" to PlaceLabel.WORK), saved.associate { it.place.id to it.label })
        saved = withLabel(saved, office, PlaceLabel.HOME)!!
        assertEquals(mapOf("w1" to null, "n2" to PlaceLabel.HOME), saved.associate { it.place.id to it.label })
    }

    @Test
    fun `a new place goes first, and one saved already stays where it is`() {
        val saved = withSaved(listOf(SavedPlace(office)), dom)!!
        assertEquals(listOf("w1", "n2"), saved.map { it.place.id })
        assertSame(saved, withSaved(saved, office.copy(name = "Büro")))
    }

    private fun places(prefix: String, n: Int) = List(n) { SavedPlace(Place(id = "$prefix$it", name = "$prefix$it", lngLat = LngLat(6.0, 50.0))) }

    @Test
    fun `a full list takes no new place, and never drops one for it`() {
        val room = places("own", MAX_SAVED - 1)
        val full = withSaved(room, dom)!!
        assertEquals(listOf(SavedPlace(dom)) + room, full)
        assertNull(withSaved(full, office))
        assertNull(withLabel(full, office, PlaceLabel.HOME))
        // a place on it can still become home
        assertEquals(listOf(SavedPlace(dom, PlaceLabel.HOME)) + room, withLabel(full, dom, PlaceLabel.HOME))
    }

    @Test
    fun `imports only what fits`() {
        val own = places("own", MAX_SAVED - 10)
        val merged = mergePlaces(own, places("imp", 200) + own[0])
        assertEquals(own + places("imp", 10), merged.saved)
        assertEquals(10 to 190, merged.added to merged.skipped)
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
