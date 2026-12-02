package org.openwebmap.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.search.SEARCH_INDEX_FORMAT
import org.openwebmap.app.core.offline.search.SearchParams
import org.robolectric.RobolectricTestRunner
import java.io.File

/** When the phone opens and closes the regions' search indexes (ADR 0014). */
@RunWith(RobolectricTestRunner::class)
class OfflineSearchRegionsTest {
    private val fixture = File("src/test/resources/fixtures/offline/tuebingen-mitte.search.sqlite")
    private val region = OfflineRegion(
        "tuebingen-mitte", "Tübingen", listOf(9.045, 48.515, 9.065, 48.525), 1, 1, "20261202T095029Zee59f09b",
        searchBytes = fixture.length(), searchFormat = SEARCH_INDEX_FORMAT,
    )
    private var installed = listOf(region)
    private var now = 1_000_000L

    private fun search(e: org.openwebmap.app.core.offline.search.OfflineSearch) = e.search(SearchParams(q = "Stiftskirche"))

    @Test
    fun `a region removed while a search runs is closed when the search is done, not before`() {
        val regions = OfflineSearchRegions({ installed }, { fixture })
        val engine = regions.use { engines ->
            // the region goes (deleted, or replaced by a newer build) in the middle of the search
            installed = emptyList()
            regions.closeGone()
            assertTrue(search(engines.single()).isNotEmpty())
            engines.single()
        }
        // done: now it is closed, and nothing is searched any more
        try {
            search(engine)
            fail("searched a closed index")
        } catch (_: IllegalStateException) {
        }
        assertEquals(0, regions.use { it.size })
        assertEquals(emptyList<OfflineRegion>(), regions.available())
    }

    @Test
    fun `a damaged index is left out, and tried again once it changed or a minute later`() {
        val file = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        file.writeText("not a database")
        val regions = OfflineSearchRegions({ installed }, { file }, nowMs = { now })
        assertEquals(listOf(region), regions.available())
        assertEquals(0, regions.use { it.size })
        // not on every keystroke
        assertEquals(emptyList<OfflineRegion>(), regions.available())
        now += 60_000
        assertEquals(listOf(region), regions.available())
        // replaced by a good file: opened at once
        now += 1000
        assertEquals(0, regions.use { it.size })
        fixture.copyTo(file, overwrite = true)
        assertEquals(1, regions.use { engines -> engines.count { search(it).isNotEmpty() } })
        assertEquals(listOf(region), regions.available())
    }
}
