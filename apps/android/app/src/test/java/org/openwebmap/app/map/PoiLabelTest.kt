package org.openwebmap.app.map

import com.google.gson.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What a tapped place of the basemap is called: what the map calls it. */
class PoiLabelTest {
    private val station = JsonObject().apply {
        addProperty("name", "Bruxelles-Central - Brussel-Centraal")
        addProperty("name:nl", "Brussel-Centraal")
        addProperty("name:fr", "Bruxelles-Central")
        addProperty("kind", "train_station")
    }

    @Test
    fun `the name in the map's language, else the name as it is`() {
        assertEquals("Brussel-Centraal", poiLabel(station, "nl"))
        assertEquals("Bruxelles-Central", poiLabel(station, "fr"))
        assertEquals("Bruxelles-Central - Brussel-Centraal", poiLabel(station, "de"))
        // before any style was set
        assertEquals("Bruxelles-Central - Brussel-Centraal", poiLabel(station, null))
    }

    @Test
    fun `no label for what has no name`() {
        assertNull(poiLabel(JsonObject().apply { addProperty("kind", "bench") }, "en"))
        assertNull(poiLabel(JsonObject().apply { addProperty("name", "  ") }, "en"))
        assertNull(poiLabel(null, "en"))
    }
}
