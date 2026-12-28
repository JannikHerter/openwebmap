package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/** The web app's ui/nearbyRank.test.ts. */
class NearbyRankTest {
    // Tags as the geocoder returns them (Mehringdamm, Berlin, 2026-12-06), trimmed
    private val curry36 = mapOf(
        "brand" to "Curry 36", "cuisine" to "sausage", "diet:vegan" to "yes", "diet:vegetarian" to "yes",
        "opening_hours" to "Mo-Su,PH 09:00-05:00", "outdoor_seating" to "sidewalk", "takeaway" to "yes",
        "wheelchair" to "yes", "wikidata" to "Q1144909", "wikimedia_commons" to "Category:Curry 36",
        "wikipedia" to "de:Curry 36",
    )
    private val primo = mapOf("cuisine" to "pizza", "outdoor_seating" to "no", "takeaway" to "only")
    private val falafel = mapOf("diet:vegan" to "yes", "diet:vegetarian" to "yes", "outdoor_seating" to "yes", "wheelchair" to "limited")
    private val burger = mapOf("cuisine" to "burger;american", "diet:vegetarian" to "yes", "outdoor_seating" to "yes")

    private fun place(id: String, category: String? = null, tags: Map<String, String> = emptyMap()) =
        Place(id = id, name = id, lngLat = LngLat(13.39, 52.49), category = category, tags = tags)

    @Test
    fun `counts a Wikidata item and an article most, details a little`() {
        assertEquals(0.0, notability(emptyMap()), 1e-9)
        assertEquals(1.0, notability(mapOf("wikidata" to "Q1")), 1e-9)
        assertEquals(1.5, notability(mapOf("wikidata" to "Q1", "wikipedia" to "de:X")), 1e-9)
        // article, Commons category, six of the detail tags
        assertEquals(1.5 + 0.25 + 0.3, notability(curry36), 1e-9)
        assertEquals(0.1, notability(primo), 1e-9)
    }

    @Test
    fun `doesn't count a brand's Wikidata item on a branch, counts hotel stars`() {
        assertEquals(0.0, notability(mapOf("brand" to "McDonald's", "wikidata" to "Q38076")), 1e-9)
        assertEquals(1.5, notability(mapOf("brand" to "Curry 36", "wikidata" to "Q1", "wikipedia" to "de:Curry 36")), 1e-9)
        assertEquals(0.4, notability(mapOf("stars" to "4")), 1e-9)
        assertEquals(0.3, notability(mapOf("stars" to "3S")), 1e-9)
        assertEquals(0.0, notability(mapOf("stars" to "yes")), 1e-9)
    }

    @Test
    fun `puts a notable place a little further first, not before one next door`() {
        val museum = mapOf("wikidata" to "Q1", "wikipedia" to "de:M")
        assertTrue(relevance(museum, 450.0) > relevance(emptyMap(), 150.0))
        assertTrue(relevance(museum, 450.0) < relevance(emptyMap(), 50.0))
        val list = listOf("a" to (emptyMap<String, String>() to 20.0), "b" to (emptyMap<String, String>() to 10.0), "c" to (curry36 to 300.0), "d" to (emptyMap<String, String>() to 900.0))
        var distances = 0
        val ranked = byRelevance(list, { it.second.first }, { distances++; it.second.second })
        assertEquals(listOf("c", "b", "a", "d"), ranked.map { it.first })
        assertEquals(list.size, distances)
    }

    private val places = listOf(
        place("curry", "amenity=fast_food", curry36),
        place("primo", "amenity=fast_food", primo),
        place("falafel", "amenity=restaurant", falafel),
        place("burger", "amenity=restaurant", burger),
        place("pizza", "amenity=restaurant", mapOf("cuisine" to "pizza")),
    )

    private fun key(f: NearbyFilter) = "${f.group.name.lowercase()}:${f.value}"

    @Test
    fun `offers chips for what some of the places have, not all or none`() {
        assertEquals(
            listOf(
                "kind:restaurant", "kind:fast_food", "attr:VEGETARIAN", "attr:VEGAN", "attr:OUTDOOR", "attr:WHEELCHAIR",
                "attr:TAKEAWAY", "cuisine:pizza",
            ),
            filterOptions(places, emptySet()).map { key(it.filter) },
        )
        val on = setOf(NearbyFilter(FilterGroup.CUISINE, "thai"), NearbyFilter(FilterGroup.ATTR, "FREE"))
        assertTrue(filterOptions(places, on).map { it.filter }.containsAll(on))
        assertTrue(filterOptions(places, emptySet()) { it.group != FilterGroup.KIND }.none { it.filter.group == FilterGroup.KIND })
    }

    @Test
    fun `combines one group's chips with or, groups with and`() {
        val outdoor = setOf(NearbyFilter(FilterGroup.ATTR, NearbyAttr.OUTDOOR.name))
        val outside = matchesFilters(outdoor)
        assertTrue(outside(places[0]))
        assertFalse(outside(places[1]))
        assertFalse(matchesFilters(setOf(NearbyFilter(FilterGroup.ATTR, NearbyAttr.WHEELCHAIR.name)))(places[2]))
        val pizzaOrBurger = setOf(NearbyFilter(FilterGroup.CUISINE, "pizza"), NearbyFilter(FilterGroup.CUISINE, "burger"))
        assertEquals(3, places.count(matchesFilters(pizzaOrBurger)))
        assertEquals(listOf("burger"), places.filter(matchesFilters(pizzaOrBurger + outdoor)).map { it.id })
        assertTrue(matchesFilters(setOf(NearbyFilter(FilterGroup.KIND, "museum")))(place("m", "tourism=museum")))
    }

    @Test
    fun `asks for pictures of the first eight places that link to something`() {
        assertTrue(hasMediaTags(mapOf("image" to "https://x")))
        assertFalse(hasMediaTags(mapOf("brand:wikidata" to "Q1", "wikidata" to "")))
        // a branch tagged with its brand's item: the chain's photo would be of another branch
        assertFalse(hasMediaTags(mapOf("brand" to "McDonald's", "wikidata" to "Q38076")))
        assertTrue(hasMediaTags(curry36))
        val list = (1..20).map { place("p$it", tags = if (it % 2 == 0) mapOf("wikidata" to "Q$it") else emptyMap()) }
        assertEquals((1..8).map { "p${it * 2}" }, rowMediaWanted(list) { it.tags }.map { it.id })
    }

    @Test
    fun `keeps a kind chip that is on, also where the list has only one kind left`() {
        val parks = listOf(place("a", "leisure=park"), place("b", "leisure=park"))
        val museum = NearbyFilter(FilterGroup.KIND, "museum")
        assertEquals(listOf(museum), filterOptions(parks, setOf(museum)).map { it.filter })
    }

    @Test
    fun `offers to search the area a few streets away, not after a pinch in place`() {
        val searched = LngLat(13.39, 52.49)
        assertFalse(movedAway(searched, LngLat(13.391, 52.4905), 16.0))
        assertTrue(movedAway(searched, LngLat(13.40, 52.49), 16.0))
        assertTrue(movedAway(null, searched, 12.0))
        assertFalse(movedAway(null, searched, 8.0))
    }

    @Test
    fun `offers no chip that would empty the list`() {
        val list = listOf(
            place("v", tags = mapOf("diet:vegan" to "yes")),
            place("o", tags = mapOf("outdoor_seating" to "yes")),
            place("op", tags = mapOf("outdoor_seating" to "yes", "cuisine" to "pizza")),
            place("p", tags = mapOf("cuisine" to "pizza")),
        )
        val vegan = filterOptions(list, setOf(NearbyFilter(FilterGroup.ATTR, "VEGAN"))).map { it.filter }
        assertFalse(NearbyFilter(FilterGroup.ATTR, "OUTDOOR") in vegan)
        assertFalse(NearbyFilter(FilterGroup.CUISINE, "pizza") in vegan)
    }

    @Test
    fun `finds a place under each of its kinds`() {
        val belfort = place("b", "tourism=attraction").copy(otherCategories = listOf("tourism=museum"))
        assertTrue(matchesFilters(setOf(NearbyFilter(FilterGroup.KIND, "museum")))(belfort))
        assertTrue(matchesFilters(setOf(NearbyFilter(FilterGroup.KIND, "attraction")))(belfort))
    }

    // what the lookup finds within each radius (nearest first), and whether each is open
    private val within = mapOf(
        1.0 to List(20) { "closed$it" to false },
        3.0 to List(20) { "closed$it" to false } + ("station" to true),
        8.0 to List(20) { "closed$it" to false } + ("station" to true) + ("late" to true),
    )

    @Test
    fun widenUntilStopsAtTheFirstRadiusWithEnough() {
        val (answer, km) = widenUntil(listOf(1.0, 3.0, 8.0), { km, _ -> within.getValue(km) to null }, { it.size }, 20)
        assertEquals(1.0, km, 0.0)
        assertEquals(20, answer.size)
    }

    @Test
    fun widenUntilCountsOnlyTheOpenOnesWithOpenNow() {
        // Sunday: the 20 nearest are all closed, the station's supermarket a step further is open
        val asked = ArrayList<Double>()
        val (answer, km) = widenUntil(listOf(1.0, 3.0, 8.0), { r, _ -> asked += r; within.getValue(r) to null }, { a -> a.count { it.second } }, 1)
        assertEquals(3.0, km, 0.0)
        assertEquals(listOf(1.0, 3.0), asked)
        assertTrue(answer.any { it.first == "station" })
    }

    @Test
    fun widenUntilKeepsTheRadiusCap() {
        val (answer, km) = widenUntil(listOf(1.0, 3.0, 8.0), { km, _ -> within.getValue(km) to null }, { a -> a.count { it.second } }, 20)
        assertEquals(8.0, km, 0.0)
        assertEquals(22, answer.size)
    }
}
