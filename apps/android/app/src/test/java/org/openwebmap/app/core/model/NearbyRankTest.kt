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
        assertEquals(listOf("c", "b", "a", "d"), byRelevance(list, { it.second.first }, { it.second.second }).map { it.first })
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
        assertTrue(matchesFilters(places[0], outdoor))
        assertFalse(matchesFilters(places[1], outdoor))
        assertFalse(matchesFilters(places[2], setOf(NearbyFilter(FilterGroup.ATTR, NearbyAttr.WHEELCHAIR.name))))
        val pizzaOrBurger = setOf(NearbyFilter(FilterGroup.CUISINE, "pizza"), NearbyFilter(FilterGroup.CUISINE, "burger"))
        assertEquals(3, places.count { matchesFilters(it, pizzaOrBurger) })
        assertEquals(listOf("burger"), places.filter { matchesFilters(it, pizzaOrBurger + outdoor) }.map { it.id })
        assertTrue(matchesFilters(place("m", "tourism=museum"), setOf(NearbyFilter(FilterGroup.KIND, "museum"))))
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
        assertTrue(matchesFilters(belfort, setOf(NearbyFilter(FilterGroup.KIND, "museum"))))
        assertTrue(matchesFilters(belfort, setOf(NearbyFilter(FilterGroup.KIND, "attraction"))))
    }

    private val halal = setOf(NearbyFilter(FilterGroup.ATTR, NearbyAttr.HALAL.name))
    private fun diet(value: String? = null) = place("$value", tags = value?.let { mapOf("diet:halal" to it) }.orEmpty())

    @Test
    fun `takes yes and only as halal, not limited or no`() {
        assertEquals(listOf("yes", "only"), listOf("yes", "only", "limited", "no").filter { matchesFilters(diet(it), halal) })
    }

    @Test
    fun `offers halal only where some places have it`() {
        fun keys(vararg values: String?) = filterOptions(values.map { diet(it) }, emptySet()).map { key(it.filter) }
        assertEquals(listOf("attr:HALAL"), keys("yes", null))
        assertEquals(emptyList<String>(), keys("no", "limited", null))
        assertEquals(emptyList<String>(), keys("yes", "only"))
    }

    @Test
    fun `knows a place that doesn't say from one that says no`() {
        assertTrue(hidesUnknown(listOf(diet("yes"), diet()), halal))
        assertFalse(hidesUnknown(listOf(diet("yes"), diet("no"), diet("limited")), halal))
        // nobody mapped whether it is halal, but the other filter rules it out
        val both = halal + NearbyFilter(FilterGroup.ATTR, NearbyAttr.WHEELCHAIR.name)
        assertFalse(hidesUnknown(listOf(place("w", tags = mapOf("wheelchair" to "no"))), both))
        assertFalse(hidesUnknown(listOf(diet()), emptySet()))
    }

    private fun fuel(vararg brands: String?) =
        brands.mapIndexed { i, brand -> place("f$i", "amenity=fuel", brand?.let { mapOf("brand" to it) }.orEmpty()) }

    private fun brand(name: String) = NearbyFilter(FilterGroup.BRAND, name)

    private fun chips(list: List<Place>, vararg active: String) =
        filterOptions(list, active.map { brand(it) }.toSet(), brands = true)
            .map { "${it.filter.value} ${it.count}${if (it.more) " more" else ""}" }

    @Test
    fun `offers the most frequent brands first, and the rest behind 'more'`() {
        val list = fuel("Jet", "Shell", "Aral", "Shell", "Aral", "Aral", "bft", "Esso", "Esso")
        assertEquals(listOf("Aral 3", "Esso 2", "Shell 2", "bft 1 more", "Jet 1 more"), chips(list))
        // a single one needs no "more"
        assertEquals(listOf("Aral 3", "Shell 2", "Jet 1"), chips(list.take(6)))
    }

    @Test
    fun `offers no brands where each has one place, all are of one, or nobody asked`() {
        assertEquals(emptyList<String>(), chips(fuel("Aral", "Shell", "Jet")))
        assertEquals(emptyList<String>(), chips(fuel("Aral", "ARAL")))
        assertEquals(emptyList<FilterOption>(), filterOptions(fuel("Aral", "Aral", "Jet"), emptySet()))
    }

    @Test
    fun `joins the ways a brand is written, and names it as most do`() {
        assertEquals(listOf("Aral 4", "BP 2"), chips(fuel("ARAL", "Aral", "Aral", "Aral AG", "BP FERMIN FERNANDEZ", "BP", null)))
        assertEquals(listOf("E.ON 3", "Citroën 2", "Ωmega 1"), chips(fuel("E.ON Drive", "E.ON", "EON", "Citroën", "CITROEN", "Ωmega")))
        // the same beginning, but another word
        assertEquals(listOf("TotalEnergies 2", "Total 1"), chips(fuel("Total", "TotalEnergies", "TotalEnergies")))
        // the longer name alone keeps it
        assertEquals(listOf("Esso Express 2", "Jet 1"), chips(fuel("Esso Express", "Esso Express", "Jet")))
    }

    @Test
    fun `keeps a brand that is on, also where the next area writes it otherwise or has none`() {
        assertEquals(listOf("Aral 2", "Jet 1"), chips(fuel("ARAL", "ARAL", "Jet"), "Aral"))
        assertEquals(listOf("Aral 0"), chips(fuel("Shell", "Jet"), "Aral"))
    }

    @Test
    fun `asks a charging station for its operator first, and takes each of several`() {
        fun station(vararg tags: Pair<String, String>) = place("c", "amenity=charging_station", tags.toMap())
        val enbw = setOf(brand("EnBW"))
        assertTrue(matchesFilters(station("operator" to "EnBW", "brand" to "Mobility"), enbw))
        assertFalse(matchesFilters(station("operator" to "Ionity", "brand" to "EnBW"), enbw))
        assertTrue(matchesFilters(station("brand" to "ENBW"), enbw))
        assertTrue(matchesFilters(station("operator" to "Mer; EnBW AG"), enbw))
        // who runs a filling station is not its brand
        val tenant = place("t", "amenity=fuel", mapOf("operator" to "EnBW"))
        assertFalse(matchesFilters(tenant, enbw))
        assertTrue(hidesUnknown(listOf(tenant), enbw))
    }

    @Test
    fun `combines one of the brands with the other filters`() {
        val list = listOf(
            place("a", tags = mapOf("brand" to "Aral", "wheelchair" to "yes")),
            place("j", tags = mapOf("brand" to "Jet", "wheelchair" to "no")),
            place("s", tags = mapOf("brand" to "Shell", "wheelchair" to "yes")),
        )
        val either = setOf(brand("Aral"), brand("Jet"))
        assertEquals(2, list.count { matchesFilters(it, either) })
        assertEquals(1, list.count { matchesFilters(it, either + NearbyFilter(FilterGroup.ATTR, NearbyAttr.WHEELCHAIR.name)) })
    }

    @Test
    fun asksFurtherAwayForWhatFewPlacesAreABrandAsTheListSpellsIt() {
        fun attr(a: NearbyAttr) = NearbyFilter(FilterGroup.ATTR, a.name)
        val list = fuel("ARAL", "Aral AG", "Aral: Nord, Süd", "Jet")
        assertEquals(listOf("brand:aral,aral ag"), furtherExtra(setOf(brand("Aral")), list))
        assertEquals(listOf("brand:aral,jet"), furtherExtra(setOf(brand("Aral"), brand("Jet")), emptyList()))
        // a charging station is known by its operator
        val station = place("c", "amenity=charging_station", mapOf("operator" to "EnBW AG"))
        assertEquals(listOf("brand:enbw,enbw ag|operator:enbw,enbw ag"), furtherExtra(setOf(brand("EnBW")), listOf(station)))
        assertEquals(
            listOf("diet:halal:yes,only", "diet:kosher:yes,only"),
            furtherExtra(setOf(attr(NearbyAttr.HALAL), attr(NearbyAttr.VEGAN), attr(NearbyAttr.KOSHER)), list),
        )
        // plenty of these nearby
        val others = setOf(NearbyFilter(FilterGroup.CUISINE, "pizza"), attr(NearbyAttr.OUTDOOR), NearbyFilter(FilterGroup.KIND, "cafe"))
        assertEquals(emptyList<String>(), furtherExtra(others, list))
    }

    @Test
    fun addsNoPlaceTwiceAlsoWhenTheListHasItFromALiveFeed() {
        fun station(id: String, north: Int, operator: String) = Place(
            id = id, name = id, lngLat = LngLat(7.0, 51 + north / 111_000.0),
            category = "amenity=charging_station", tags = mapOf("operator" to operator),
        )
        val listed = listOf(station("N1", 0, "EnBW"), station("overture:1", 20, "EnBW"), station("charging:x:1", 1000, "EnBW AG"))
        val found = listOf(station("N1", 0, "EnBW"), station("N2", 50, "EnBW"), station("N3", 1100, "EnBW"), station("N4", 1300, "EnBW"))
        fun ids(name: String) = notListed(found, listed, setOf(brand(name))).map { it.id }
        assertEquals(listOf("N2", "N4"), ids("EnBW"))
        // the feed's station is another one's
        assertEquals(listOf("N2", "N3", "N4"), ids("Ionity"))
    }

    @Test
    fun `names the filters to blame for an empty list`() {
        val places = listOf(place("1"), place("2"), place("3"))
        fun blamed(vararg filters: Pair<String, Set<String>>) =
            emptiedBy(places, filters.toList()) { (_, ids), p -> p.id in ids }.map { it.first }
        assertEquals(listOf("Aral"), blamed("open" to setOf("1", "2"), "Aral" to emptySet()))
        // each has places, none has both
        assertEquals(listOf("open", "Aral"), blamed("open" to setOf("1"), "Aral" to setOf("2")))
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
