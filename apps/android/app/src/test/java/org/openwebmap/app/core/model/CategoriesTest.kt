package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/** The category words of the web app's search/intent.test.ts (they were ui/categories.test.ts). */
class CategoriesTest {
    @Test
    fun `understands category words in English, German and Dutch`() {
        assertEquals(Category.PHARMACY, matchCategory("Apotheke"))
        assertEquals(Category.CHARGING, matchCategory("laadpaal"))
        assertEquals(Category.CHARGING, matchCategory("Ladesäule"))
        assertEquals(Category.FUEL, matchCategory("gas station"))
        assertEquals(Category.CAFE, matchCategory("Cafés in der Nähe"))
        assertEquals(Category.PARKING, matchCategory("parkeergarage"))
        assertEquals(Category.ATM, matchCategory("pinautomaat"))
        assertEquals(Category.ATM, matchCategory("Geldautomat"))
        assertEquals(Category.TOILETS, matchCategory("toiletten"))
        assertEquals(Category.POST, matchCategory("postkantoor"))
    }

    @Test
    fun `understands things to do and museums`() {
        assertEquals(Category.SIGHTS, matchCategory("Sehenswürdigkeiten"))
        assertEquals(Category.SIGHTS, matchCategory("things to do"))
        assertEquals(Category.SIGHTS, matchCategory("bezienswaardigheden"))
        assertEquals(Category.SIGHTS, matchCategory("que faire"))
        assertEquals(Category.MUSEUM, matchCategory("Museum"))
        assertEquals(Category.MUSEUM, matchCategory("musées"))
        // a museum's name is a name
        assertNull(matchCategory("Museum Ludwig"))
    }

    @Test
    fun `understands French category words`() {
        assertEquals(Category.PHARMACY, matchCategory("pharmacie"))
        assertEquals(Category.CHARGING, matchCategory("Borne de recharge"))
        assertEquals(Category.FUEL, matchCategory("station-service"))
        assertEquals(Category.ATM, matchCategory("distributeur à proximité"))
        assertEquals(Category.HOTEL, matchCategory("chambre d'hôte"))
        assertEquals(Category.POST, matchCategory("bureau de poste"))
    }

    @Test
    fun `understands the names of trades (without chips of their own)`() {
        assertEquals(Category.BUTCHER, matchCategory("Metzger"))
        assertEquals(Category.BUTCHER, matchCategory("Fleischerei"))
        assertEquals(Category.BUTCHER, matchCategory("slagerij"))
        assertEquals(Category.BAKERY, matchCategory("Bäckerei"))
        assertEquals(Category.BAKERY, matchCategory("boulangerie"))
        assertEquals(Category.HAIRDRESSER, matchCategory("Friseur in der Nähe"))
        assertEquals(Category.DOCTORS, matchCategory("Arzt"))
        assertEquals(Category.DOCTORS, matchCategory("huisarts"))
        assertEquals(Category.BANK, matchCategory("Bank"))
    }

    @Test
    fun `matches while typing, but not names or short input`() {
        assertEquals(Category.FUEL, matchCategory("tanks"))
        assertNull(matchCategory("Hotel Adlon"))
        assertNull(matchCategory("Köln"))
        assertNull(matchCategory("ca"))
        // a town, though "metzger" begins with it
        assertNull(matchCategory("Metz"))
        assertNull(matchCategory("Sparkasse"))
    }

    @Test
    fun `a found place belongs to the chosen category of its tag`() {
        fun place(tag: String?) = Place(id = "x", name = "x", lngLat = LngLat(6.9, 50.9), category = tag)
        val chosen = listOf(Category.CAFE, Category.FUEL)
        assertEquals(Category.FUEL, categoryOf(place("amenity=fuel"), chosen))
        assertEquals(Category.CAFE, categoryOf(place("shop=bakery"), chosen))
        assertNull(categoryOf(place("amenity=pharmacy"), chosen))
        assertNull(categoryOf(place(null), chosen))
    }
}
