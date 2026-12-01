package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The web app's ui/categories.test.ts (without its "post" category, which the app doesn't have). */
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
    }

    @Test
    fun `understands French category words`() {
        assertEquals(Category.PHARMACY, matchCategory("pharmacie"))
        assertEquals(Category.CHARGING, matchCategory("Borne de recharge"))
        assertEquals(Category.FUEL, matchCategory("station-service"))
        assertEquals(Category.ATM, matchCategory("distributeur à proximité"))
        assertEquals(Category.HOTEL, matchCategory("chambre d'hôte"))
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
}
