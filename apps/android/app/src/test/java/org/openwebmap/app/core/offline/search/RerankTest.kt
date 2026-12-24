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
