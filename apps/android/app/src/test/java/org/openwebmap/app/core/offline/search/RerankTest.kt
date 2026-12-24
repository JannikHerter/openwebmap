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
}
