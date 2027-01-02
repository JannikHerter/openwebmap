package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.importer.parsePlaces
import org.openwebmap.app.core.text.SharedList
import org.openwebmap.app.core.text.decodeList
import org.openwebmap.app.core.text.encodeList
import org.openwebmap.app.core.text.mergePlaces
import org.openwebmap.app.core.text.shareablePlaces
import org.openwebmap.app.core.text.toGeoJSON
import org.openwebmap.app.core.text.withSavedCopy

/** A port of the web app's place/lists.test.ts. */
class ListsTest {
    private fun place(id: String, vararg lists: String) =
        SavedPlace(Place(id = id, name = id, lngLat = LngLat(6 + id[0].code / 1000.0, 50.0))).withLists(lists.toList())

    private val a = place("a", "🏖️ Holiday", "Food")
    private val b = place("b", "Food")
    private val c = place("c")
    private val saved = listOf(a, b, c)
    private fun byId(places: List<SavedPlace>) = places.map { (listOf(it.place.id) + it.lists).joinToString(" ") }

    @Test
    fun `a list's name starts with its emoji, whatever sort of emoji`() {
        for (emoji in listOf("🏖️", "❤️", "⭐", "👨‍👩‍👧", "👍🏽", "🇩🇪", "🏴󠁧󠁢󠁳󠁣󠁴󠁿", "1️⃣", "↗️")) {
            assertEquals(NameParts(emoji, "My list"), splitEmoji("$emoji My list"))
        }
        for (name in listOf("Holiday", "2027", "→ Köln", "#1", "Ärzte 🏥")) assertEquals(NameParts(null, name), splitEmoji(name))
        assertEquals(NameParts("🍕", ""), splitEmoji("🍕"))
    }

    @Test
    fun `a list is found by its words, unless the emoji says it is another one`() {
        val names = listOf("🏖️ Holiday", "Food")
        assertEquals("🏖️ Holiday", listNamed(names, " holiday "))
        assertEquals("Food", listNamed(names, "🍕 food"))
        assertEquals("🎿 Holiday", listNamed(names, "🎿 Holiday"))
        assertEquals("Holidays 2027", listNamed(names, "Holidays  2027"))
        assertEquals("🍕", listNamed(listOf("🍕"), "🍕"))
        assertEquals("🍷", listNamed(listOf("🍕"), "🍷"))
        assertNull(listNamed(names, "  "))
        val finder = ListFinder(names)
        assertEquals(listOf("Trip", "Trip", "🏖️ Holiday", "Trip"), listOf("Trip", "🎿 trip", "holiday", "🍷 Trip").map(finder::find))
    }

    @Test
    fun `typing istanbul finds and reuses İstanbul without dropping other accents`() {
        val trip = place("p", "⭐ İstanbul")
        assertEquals("⭐ İstanbul", listNamed(trip.lists, "istanbul"))
        assertEquals(listOf(trip), calledBy(listOf(trip), "istanbul"))
        assertEquals("Koln", listNamed(listOf("Köln"), "Koln"))
        assertEquals("kır", listNamed(listOf("kir"), "kır"))
    }

    @Test
    fun `a place on several lists is in the group of each, and one on none in the first`() {
        assertEquals(
            listOf(SavedGroup(null, listOf(c)), SavedGroup("🏖️ Holiday", listOf(a)), SavedGroup("Food", listOf(a, b))),
            groupByList(saved),
        )
    }

    @Test
    fun `a place goes on a list and off it, whichever was first`() {
        var next = withOnList(saved, "c", "Food", true)
        next = withOnList(next, "c", "Köln", true)
        assertEquals(c.copy(list = "Food", moreLists = listOf("Köln")), next[2])
        next = withOnList(next, "c", "Food", false)
        assertEquals(c.copy(list = "Köln"), next[2])
        assertEquals(saved, withOnList(next, "c", "Köln", false))
    }

    @Test
    fun `lists are read when an older version, which knows only the first, changed it`() {
        assertEquals(listOf("Food"), a.copy(list = "Food").lists)
        assertEquals(listOf("Food"), a.copy(list = null).lists)
    }

    @Test
    fun `renames a list in every place, also only its emoji`() {
        assertEquals(
            RenamedList(listOf(a.copy(moreLists = listOf("🍽️ Food")), b.copy(list = "🍽️ Food"), c), "🍽️ Food"),
            withRenamedList(saved, "Food", "🍽️ Food"),
        )
        assertSame(saved, withRenamedList(saved, "Food", " ").saved)
    }

    @Test
    fun `makes one list of two when it gets the other's name`() {
        val (next, name) = withRenamedList(saved, "Food", "holiday")
        assertEquals("🏖️ Holiday", name)
        assertEquals(listOf("a 🏖️ Holiday", "b 🏖️ Holiday", "c"), byId(next))
        assertEquals(saved, withUndone(next, saved, next))
    }

    @Test
    fun `respects later additions and removals when undoing a merge`() {
        val merged = withRenamedList(saved, "Food", "holiday").saved
        val added = withOnList(withOnList(merged, "a", "Köln", true), "b", "Köln", true)
        assertEquals(listOf("a 🏖️ Holiday Food Köln", "b Food Köln", "c"), byId(withUndone(added, saved, merged)))
        val off = withOnList(added, "a", "🏖️ Holiday", false)
        assertEquals(listOf("a Köln Food", "b Food Köln", "c"), byId(withUndone(off, saved, merged)))
    }

    @Test
    fun `deletes a list with or without the places that are nowhere else`() {
        val all = saved + place("h", "Food").copy(label = PlaceLabel.HOME) + place("m", "Food").copy(ownLabel = "Mum")
        assertEquals(listOf("a 🏖️ Holiday", "b", "c", "h", "m"), byId(withoutList(all, "Food", false)))
        assertEquals(listOf("a 🏖️ Holiday", "c", "h", "m"), byId(withoutList(all, "Food", true)))
    }

    @Test
    fun `takes one place off a list, and forgets it when it was on no other`() {
        assertEquals(listOf("a 🏖️ Holiday", "b Food", "c"), byId(withoutPlace(saved, "a", "Food")))
        assertEquals(listOf("a 🏖️ Holiday Food", "c"), byId(withoutPlace(saved, "b", "Food")))
        assertEquals(listOf("a 🏖️ Holiday Food", "b Food"), byId(withoutPlace(saved, "c", null)))
    }

    @Test
    fun `takes a change back, and only that`() {
        val home = b.copy(label = PlaceLabel.HOME)
        // since then: a new place, a note, and another home
        val d = place("d").copy(label = PlaceLabel.HOME)
        val noted = a.copy(note = "since")
        assertEquals(listOf(d, b, noted, c), withUndone(listOf(d, noted, c), listOf(a, home, c), listOf(a, c)))
        // the place itself was saved again meanwhile: what it has now stays, the rest comes back
        val old = b.copy(moreLists = listOf("Köln"), note = "old", ownLabel = "Mum")
        assertEquals(listOf(old, a, c), withUndone(listOf(place("b"), a, c), listOf(a, old, c), listOf(a, c)))
        val again = place("b", "New").copy(label = PlaceLabel.WORK, note = "new")
        assertEquals(listOf(again, a, c), withUndone(listOf(again, a, c), listOf(a, old, c), listOf(a, c)))
    }

    @Test
    fun `finds places by the user's own words for them`() {
        val mum = place("m").copy(ownLabel = "👵 Granny")
        val all = saved + mum
        assertEquals(listOf(a, b), calledBy(all, "food"))
        assertEquals(listOf(a), calledBy(all, " holiday "))
        assertEquals(listOf(mum), calledBy(all, "gran"))
        // (a place's own name is the search's business)
        assertEquals(emptyList<SavedPlace>(), calledBy(all, "a") - mum)
        assertEquals(emptyList<SavedPlace>(), calledBy(all, " "))
    }

    @Test
    fun `lists travel in a file, whose first list older versions read as the only one`() {
        val file = toGeoJSON(listOf(a, place("m").copy(ownLabel = "👵 Granny")))
        assertTrue(file.contains("\"list\": \"🏖️ Holiday\""))
        val (first, second) = parsePlaces(file)
        assertEquals("🏖️ Holiday" to listOf("Food"), first.list to first.moreLists)
        assertEquals("👵 Granny", second.ownLabel)
    }

    @Test
    fun `lists are read from files made before, and from broken ones`() {
        fun read(properties: String) =
            parsePlaces("""{"type":"Feature","geometry":{"type":"Point","coordinates":[6,50]},"properties":{"name":"x",$properties}}""")[0]
        val old = read(""""list":"Trip  2027","note":"n","label":"home"""")
        assertEquals(old.copy(label = PlaceLabel.HOME, note = "n", list = "Trip 2027", moreLists = emptyList()), old)
        val odd = read(""""list":5,"moreLists":["Food",7,"","Food"],"ownLabel":["x"]""")
        assertEquals("Food" to emptyList<String>(), odd.list to odd.moreLists)
        assertNull(odd.ownLabel)
    }

    @Test
    fun `lists are imported whole, also places that are saved already go on them`() {
        val imported = listOf(
            place("b", "holiday").copy(note = "theirs"),
            place("d", "holiday"),
            place("d", "New").copy(note = "of the second copy", label = PlaceLabel.WORK),
            place("e", "new"),
        )
        val merged = mergePlaces(saved, imported)
        assertEquals(Triple(2, 1, 0), Triple(merged.added, merged.updated, merged.skipped))
        assertEquals(listOf("a 🏖️ Holiday Food", "b Food 🏖️ Holiday", "c", "d 🏖️ Holiday New", "e New"), byId(merged.saved))
        assertNull(merged.saved[1].note)
        assertEquals("of the second copy" to PlaceLabel.WORK, merged.saved[3].note to merged.saved[3].label)
        // a second time there is nothing to do
        assertSame(merged.saved, mergePlaces(merged.saved, imported).saved)
        // a full list takes no new place, but those it has go on the lists
        val full = mergePlaces(saved + List(MAX_SAVED - 3) { place("x$it") }, imported)
        assertEquals(Triple(0, 1, 2), Triple(full.added, full.updated, full.skipped))
    }

    @Test
    fun `lists are shared without the user's own words for a place or its other lists`() {
        val mum = place("m", "Food", "Family").copy(ownLabel = "Mum", note = "n")
        assertEquals(listOf(SavedPlace(mum.place)), shareablePlaces(listOf(mum), false))
        val shared = encodeList(SharedList("🍽️ Food", shareablePlaces(listOf(mum), true)))
        assertFalse(shared.contains("Mum") || shared.contains("Family"))
    }

    @Test
    fun `lists are copied whole from a link, onto the list of that name`() {
        val list = decodeList("""{"v":1,"n":"food","p":[["c",6.099,50],["New",6.5,50.5]]}""")!!
        val copy = withSavedCopy(saved, list, "Shared list")
        assertEquals(Triple(1, 0, "Food"), Triple(copy.added, copy.skipped, copy.name))
        assertEquals(listOf("New Food", "a 🏖️ Holiday Food", "b Food", "c Food"), copy.saved.map { (listOf(it.place.name) + it.lists).joinToString(" ") })
        assertSame(copy.saved, withSavedCopy(copy.saved, list, "Shared list").saved)
    }

    @Test
    fun `a place saved as a label of the map keeps its lists when the search names it`() {
        val found = Place(id = "N1", name = "Café", lngLat = LngLat(6.0, 50.0))
        val tapped = place("poi:Café", "Food", "Köln").copy(ownLabel = "Ours")
        assertEquals(listOf(tapped.copy(place = found)), withResolved(listOf(tapped), tapped.place.id, found))
        // saved under both: one place on the lists of both, with one label
        val own = SavedPlace(found, PlaceLabel.WORK, list = "Köln")
        assertEquals(listOf(own.copy(moreLists = listOf("Food"))), withResolved(listOf(tapped, own), tapped.place.id, found))
    }
}
