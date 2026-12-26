package org.openwebmap.app.map

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Where the mapped trees come from. What the map draws of them: MapOverlaysTest. */
class TreeLayerTest {
    private val server = "https://example.org/maps"
    private val region = "/files/koeln.20261128T130623Z.pmtiles"

    private fun tiles(offlineMap: String? = null, offlineBytes: Long? = null, missing: Boolean = false, serverUrl: String = server) =
        treeTiles(serverUrl, offlineMap, offlineBytes, missing) { "token" }

    @Test
    fun `the server's trees, by the build of their archive`() {
        assertEquals("pmtiles://$server/tiles/trees.pmtiles?v=token", tiles())
        // a server from before them, and none chosen yet
        assertNull(tiles(missing = true))
        assertNull(tiles(serverUrl = ""))
    }

    @Test
    fun `a downloaded region has its own or none, whatever the server has`() {
        val file = "pmtiles://file:///files/koeln.20261128T130623Z.trees.pmtiles"
        assertEquals(file, tiles(region, 5))
        assertEquals(file, tiles(region, 5, missing = true))
        assertNull(tiles(region, 0))
        assertNull(tiles(region, null))
    }
}
