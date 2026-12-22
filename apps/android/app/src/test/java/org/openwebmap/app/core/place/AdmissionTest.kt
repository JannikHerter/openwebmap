package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

/** The web app's admission.test.ts. */
class AdmissionTest {
    private fun entry(vararg tags: Pair<String, String>, category: String = "tourism=museum") =
        admission(Place("N1", "x", LngLat(6.0, 50.0), category = category, osmType = "node", osmId = 1, tags = mapOf(*tags)))

    @Test
    fun `links mapped tickets at any attraction, else the venue's website for its prices`() {
        val website = "https://www.mundaneum.org/"
        val booking = "https://mundaneum.org/billetterie/"
        val tickets = AdmissionLink(booking, "mundaneum.org", tickets = true)
        val prices = AdmissionLink(website, "mundaneum.org", tickets = false)
        assertEquals(tickets, entry("fee" to "yes", "website" to website, "reservation:website" to booking)?.link)
        assertEquals(Admission(null, link = tickets), entry("website:booking" to booking))
        assertEquals(prices, entry("fee" to "yes", "website" to website)?.link)
        assertEquals(prices, entry("fee" to "yes", "contact:website" to website)?.link)
        // nothing to pay, or nothing known about it: the card's website row is enough
        assertEquals(Admission(AdmissionFee.FREE), entry("fee" to "no", "website" to website))
        assertNull(entry("website" to website))
        assertNull(entry("fee" to "yes", "website:booking" to "javascript:alert(1)")!!.link)
    }

    @Test
    fun `never drop the conditions from a price or assume free entry`() {
        assertEquals("5 EUR", entry("fee" to "yes", "charge" to "5 EUR")?.charge)
        assertEquals(AdmissionFee.VARIABLE, entry("fee" to "no", "fee:conditional" to "yes @ (Sa-Su)")?.fee)
        assertEquals(
            Admission(AdmissionFee.VARIABLE),
            entry("fee" to "yes", "charge" to "5 EUR", "charge:conditional" to "3 EUR @ (Mo)"),
        )
        assertEquals(Admission(AdmissionFee.PAID), entry("fee" to "yes", "charge" to "5 EUR/hour"))
        assertNull(entry("fee" to "yes", category = "amenity=parking"))
    }
}
