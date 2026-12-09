package org.openwebmap.app.core.timeline

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace

class VisitNamesTest {
    private fun visit(at: LngLat, radiusM: Double = 30.0) = Visit(0, 3_600_000, at, radiusM, 20)
    private fun saved(name: String, at: LngLat, label: PlaceLabel? = null) = SavedPlace(Place("p-$name", name, at), label)

    @Test
    fun `a saved place where the visit was names it, home and work first`() = runBlocking {
        val bakery = saved("Bakery", offset(HOME, 30.0, 0.0))
        val home = saved("Flat", offset(HOME, 80.0, 0.0), PlaceLabel.HOME)
        val names = VisitNames({ listOf(bakery, home) }, { emptyList() }, { "de" }, { error("not asked: a saved place answers") })
        assertEquals(VisitName("Flat", PlaceLabel.HOME, saved = true), names.of(visit(HOME)))
        // too far for a saved place: the phone's search
        val far = VisitNames({ listOf(saved("Bakery", offset(HOME, 500.0, 0.0))) }, { emptyList() }, { "de" }, { Place("r", "Marktplatz 1", it) })
        assertEquals(VisitName("Marktplatz 1"), far.of(visit(HOME)))
    }

    @Test
    fun `the phone's search is asked once per place, and its failure is no name`() = runBlocking {
        var asked = 0
        val names = VisitNames({ emptyList() }, { emptyList() }, { "de" }) { asked++; Place("r", "Stiftskirche", it) }
        names.of(visit(HOME))
        names.of(visit(offset(HOME, 2.0, 2.0)))
        assertEquals(1, asked)
        val none = VisitNames({ emptyList() }, { emptyList() }, { "de" }) { throw ApiException("no region on the phone") }
        assertNull(none.of(visit(HOME)))
    }

    @Test
    fun `another language asks the phone's search again`() = runBlocking {
        var language = "de"
        val names = VisitNames({ emptyList() }, { emptyList() }, { language }) { Place("r", if (language == "de") "Marktplatz" else "Market Square", it) }
        assertEquals(VisitName("Marktplatz"), names.of(visit(HOME)))
        language = "en"
        assertEquals(VisitName("Market Square"), names.of(visit(HOME)))
    }

    @Test
    fun `a name asked for names the same place on other days, after the saved places`() = runBlocking {
        val asked = listOf(LookedUpName(0, offset(HOME, 40.0, 0.0), "Stadtbibliothek"))
        val names = VisitNames({ emptyList() }, { asked }, { "de" }) { error("not asked: the name asked for answers") }
        assertEquals(VisitName("Stadtbibliothek"), names.of(visit(HOME)))
        val home = saved("Flat", HOME, PlaceLabel.HOME)
        assertEquals(VisitName("Flat", PlaceLabel.HOME, saved = true), VisitNames({ listOf(home) }, { asked }, { "de" }) { null }.of(visit(HOME)))
        // elsewhere it names nothing
        assertNull(VisitNames({ emptyList() }, { asked }, { "de" }) { null }.of(visit(offset(HOME, 900.0, 0.0))))
    }

    @Test
    fun `the timeline's connection never reaches a server`() = runBlocking {
        val failed = runCatching { PhoneOnly.get("/api/search/reverse", emptyList()) }.exceptionOrNull()
        assertEquals(ApiException::class, failed!!::class)
        val posted = runCatching { PhoneOnly.postJson("/api/route/trace_route", "{}") }.exceptionOrNull()
        assertEquals(ApiException::class, posted!!::class)
    }
}
