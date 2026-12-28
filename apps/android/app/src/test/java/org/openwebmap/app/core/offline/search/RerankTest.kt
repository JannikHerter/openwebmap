package org.openwebmap.app.core.offline.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Port of engine/crates/owm-search/src/rerank.rs's tests. */
class RerankTest {
    @Test
    fun `house number in the street name`() {
        fun house(hn: String) =
            View(housenumber = hn, street = normPhrase("Rue du 9 mai 1944"), terms = mutableListOf(normPhrase("Hesperange")))
        val street = View(name = normPhrase("Rue du 9 mai 1944"))
        // the 9 typed after (or before) the name is the house's, the name keeps its own 9
        // (as well as another number on that street is)
        for ((q, other) in listOf(
            "Rue du 9 mai 1944 9" to "Rue du 9 mai 1944 8",
            "9 Rue du 9 mai 1944" to "8 Rue du 9 mai 1944",
            "Rue du 9 mai 1944 9, Hesperange" to "Rue du 9 mai 1944 8, Hesperange",
        )) {
            val h = rerank(RerankQuery(q), house("9"))
            assertEquals(q, rerank(RerankQuery(other), house("8")), h, 0.0)
            assertTrue(q, h > rerank(RerankQuery(q), street))
        }
        // the street's number alone isn't the house's
        assertTrue(rerank(RerankQuery("Rue du 9 mai 1944"), house("9")) < rerank(RerankQuery("Rue du 9 mai 1944"), street))
    }

    @Test
    fun `part of a name in another language`() {
        val street = View(
            name = normPhrase("Rustaweli-Allee"),
            others = listOf(normPhrase("Shota Rustaveli Avenue"), normPhrase("shota rustavelis gamziri")),
            terms = listOf(normPhrase("Tiflis")),
        )
        val theatre = View(
            name = normPhrase("რუსთაველის თეატრი"),
            others = listOf(normPhrase("Rustaveli National Theatre")),
            street = normPhrase("Rustaweli-Allee"),
        )
        for (q in listOf("Rustaveli Avenue", "Rustaveli Avenue, Tiflis", "Rustaveli Avenue Tiflis")) {
            assertTrue(q, rerank(RerankQuery(q), street) > rerank(RerankQuery(q), theatre))
        }
        // a little less than the same part of the name shown
        val shown = View(name = normPhrase("Shota Rustaveli Avenue"))
        val q = RerankQuery("Rustaveli Avenue")
        assertTrue(rerank(q, street) < rerank(q, shown))
        assertTrue(rerank(q, street) > 0.8 * rerank(q, shown))
        // (it orders the places, but ends no search)
        assertEquals(0.0, rerank(RerankQuery("Rustaveli Avenue"), street, parts = false), 0.0)
        // the name shown and the town explain more than the other name, which has the town in it
        val hotel = View(name = "hilton", terms = listOf("berlin"))
        val named = View(name = "hilton", others = listOf(normPhrase("Berlin Hilton Hotel")), terms = listOf("berlin"))
        assertEquals(rerank(RerankQuery("Hilton Berlin"), hotel), rerank(RerankQuery("Hilton Berlin"), named), 0.0)
        // nor does it make a well-known place less that nothing else of the query matches
        val museum = View(name = normPhrase("Μουσείο"), importance = 0.6)
        val known = View(name = normPhrase("Μουσείο"), importance = 0.6, others = listOf(normPhrase("Modern Art Museum")))
        assertTrue(rerank(RerankQuery("art museu"), known) >= rerank(RerankQuery("art museu"), museum))
        // the name shown keeps its score when it explains as much
        val both = View(name = normPhrase("Shota Rustaveli Avenue"), others = listOf(normPhrase("Avenue Rustaveli Shota")))
        assertEquals(rerank(q, shown), rerank(q, both), 0.0)
    }

    @Test
    fun `short names`() {
        fun view(name: String, short: String, terms: List<String> = emptyList()) = View(
            name = normPhrase(name),
            secondary = listOf(normPhrase(name), normPhrase(short)),
            short = listOf(normPhrase(short)),
            terms = terms,
        )
        val store = view("Kaufhaus des Westens", "KaDeWe", listOf("berlin"))
        // as exact as a name in another language, however it is typed
        assertEquals(0.95, rerank(RerankQuery("KaDeWe"), store), 0.0)
        assertEquals(0.95, rerank(RerankQuery("kadewe"), store), 0.0)
        assertEquals(0.75, rerank(RerankQuery("KaDe"), store), 0.0)
        assertTrue(rerank(RerankQuery("KaDeWe Berlin"), store) > 0.6)
        // a few letters are one in capitals, else the start of a name ("Tumblingerstraße")
        val uni = view("Technische Universität München", "TUM")
        assertEquals(0.95, rerank(RerankQuery("TUM"), uni), 0.0)
        assertEquals(rerank(RerankQuery("tum"), View(name = normPhrase("Tumblingerstraße"))), rerank(RerankQuery("tum"), uni), 0.0)
        assertEquals(0.8, rerank(RerankQuery("Tum"), uni), 0.0)
        // … which never counts less than without it
        assertEquals(0.9, rerank(RerankQuery("burg"), view("Burg (Spreewald)", "Burg")), 0.0)
        val eth = View(name = "swiss federal institute of technology", secondary = listOf("eth zurich", "eth"), short = listOf("eth"))
        assertEquals(0.85, rerank(RerankQuery("eth"), eth), 0.0)
    }

    @Test
    fun `a typo search doesn't correct words to abbreviations and official names`() {
        fun names(vararg names: Pair<String, String>, typed: String) =
            DocInfo("R1", mapOf(*names), null, null, IntArray(5), null, "DE", emptyMap(), null, 0, DoubleArray(0))
                .onlyTypedRight(normPhrase(typed).split(' ')).names
        val verden = arrayOf("default" to "Verden (Aller)", "short" to "Verden")
        assertEquals(mapOf("default" to "Verden (Aller)"), names(*verden, typed = "Verdun"))
        val uni = arrayOf("default" to "Heinrich-Heine-Universität", "short" to "Uni Düsseldorf;HHU")
        assertEquals(mapOf(uni[0], "short" to "HHU"), names(*uni, typed = "hhu düseldorf"))
    }

    @Test
    fun `old names`() {
        val v = View(name = normPhrase("Institut für theatrale Zukunftsforschung"), old = listOf(normPhrase("Löwen")))
        // below an exact match (0.95 and up), as a current name that starts with the query
        assertEquals(0.9, rerank(RerankQuery("Löwen"), v), 0.0)
        assertEquals(0.75, rerank(RerankQuery("Löw"), v), 0.0)
    }

    @Test
    fun `one of its other names, whole, before the start of the shown one`() {
        val v = View(name = normPhrase("Avenue Clemenceau - Clemenceaulaan"), others = listOf("Avenue Clemenceau", "Clemenceaulaan").map(::normPhrase))
        assertEquals(0.95, rerank(RerankQuery("Avenue Clemenceau"), v), 0.0)
        assertEquals(0.8, rerank(RerankQuery("Avenue Clem"), v), 0.0)
    }

    private val names = mapOf("default" to "Gedimino pr.", "de" to "Gediminas-Prospekt", "old" to "Stalino al.")

    private fun house(query: String, names: Map<String, String> = this.names): Pair<Double, View> {
        val shown = View(housenumber = "16", street = normPhrase(names["de"] ?: names.getValue("default")), terms = listOf("vilnius"))
        return rerankStreet(RerankQuery(query), shown, names)
    }

    @Test
    fun `a house is found by the street's name on the sign, whatever language the app is in`() {
        val translated = house("Gediminas-Prospekt 16 Vilnius")
        assertEquals("gediminas prospekt", translated.second.street)
        val sign = house("Gedimino pr. 16 Vilnius")
        assertEquals("gedimino pr", sign.second.street)
        // as with the app in the street's own language
        assertEquals(house("Gedimino pr. 16 Vilnius", names - "de").first, sign.first, 0.0)
        // the street itself, which has no number, explains less
        val street = View(name = "gediminas prospekt", secondary = listOf("gedimino pr"), local = "gedimino pr", terms = listOf("vilnius"))
        assertTrue(sign.first > rerank(RerankQuery("Gedimino pr. 16 Vilnius"), street))
    }

    @Test
    fun `a street's other name in its own language counts less than its name`() {
        val giuseppe = mapOf("default" to "Via Giuseppe Garibaldi", "alt" to "Via Garibaldi")
        val (rr, view) = house("Via Garibaldi 16", giuseppe)
        assertEquals("via garibaldi", view.street)
        assertTrue(rr < house("Via Garibaldi 16", mapOf("default" to "Via Garibaldi")).first)
        // both names in one tag
        assertEquals("beta", house("Beta 16", mapOf("default" to "Alpha;Beta")).second.street)
    }

    @Test
    fun `a street's former name and another street change nothing`() {
        for (q in listOf("Stalino al. 16 Vilnius", "Pilies g. 16 Vilnius")) {
            val (rr, view) = house(q)
            assertEquals(q, "gediminas prospekt", view.street)
            assertEquals(q, rerank(RerankQuery(q), view), rr, 0.0)
        }
    }
}
