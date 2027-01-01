package org.openwebmap.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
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
        assertThrows("searched a closed index", IllegalStateException::class.java) { search(engine) }
        assertEquals(0, regions.use { it.size })
        assertEquals(emptyList<OfflineRegion>(), regions.available())
    }

    @Test
    fun `a damaged index is left out, and tried again once it changed or a minute later`() {
        val file = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        file.writeText("not a database")
        val damaged = ArrayList<OfflineRegion>()
        val regions = OfflineSearchRegions({ installed }, { file }, nowMs = { now }, onDamaged = { damaged += it })
        assertEquals(listOf(region), regions.available())
        assertEquals(0, regions.use { it.size })
        // the store is told: it drops the file, and "Update" downloads it again
        assertEquals(listOf(region), damaged)
        // not on every keystroke
        assertEquals(emptyList<OfflineRegion>(), regions.available())
        assertFalse(regions.hasIndex())
        now += 60_000
        assertEquals(listOf(region), regions.available())
        assertTrue(regions.hasIndex())
        // replaced by a good file: opened at once
        now += 1000
        assertEquals(0, regions.use { it.size })
        fixture.copyTo(file, overwrite = true)
        assertEquals(1, regions.use { engines -> engines.count { search(it).isNotEmpty() } })
        assertEquals(listOf(region), regions.available())
    }

    @Test
    fun `a preview must match the object, the linked article and the requested language`() {
        val regions = OfflineSearchRegions({ installed }, { fixture })
        val church = Place(
            "W29274390", "Stiftskirche St. Georg", LngLat(9.056, 48.5201), osmType = "way", osmId = 29274390,
            tags = mapOf("wikidata" to "Q875952", "wikipedia" to "de:Stiftskirche (Tübingen)"),
        )
        for (language in listOf("en", "de")) {
            val text = checkNotNull(regions.preview(church, language)).description
            assertEquals(regions.description(church, language), text)
            assertEquals(language, text.lang)
        }
        assertNull(regions.preview(church.copy(osmId = 1), "de"))
        assertNull(regions.preview(church.copy(osmType = "node"), "de"))
        assertNull(regions.preview(church.copy(tags = church.tags + ("wikidata" to "Q1")), "de"))
        assertNull(regions.preview(church.copy(tags = emptyMap()), "de"))
        // The ordinary offline fallback can still offer an English article in the French UI.
        assertNull(regions.preview(church, "fr"))
        assertEquals("en", regions.description(church, "fr")?.lang)
        // an update of the same build adds its extra places: another record, the same index
        installed = listOf(region.copy(poisBytes = 5))
        assertEquals("de", regions.preview(church, "de")?.description?.lang)
        assertEquals("de", regions.description(church, "de")?.lang)
        installed = emptyList()
        assertNull(regions.preview(church, "de"))
    }

    @Test
    fun `the place card's text opens only the indexes of the regions the place is in`() {
        val far = region.copy(id = "far", bbox = listOf(6.8, 50.85, 7.1, 51.05))
        // the far region's file would fail to open: it must not be tried
        val junk = File.createTempFile("far", ".search.sqlite").apply { deleteOnExit(); writeText("not a database") }
        val damaged = ArrayList<OfflineRegion>()
        installed = listOf(far, region)
        val regions = OfflineSearchRegions({ installed }, { r -> if (r.id == "far") junk else fixture }, onDamaged = { damaged += it })
        val church = org.openwebmap.app.core.model.Place(
            id = "W29274390", name = "Stiftskirche St. Georg", lngLat = org.openwebmap.app.core.geo.LngLat(9.0560, 48.5201),
            osmType = "way", osmId = 29274390,
        )
        assertTrue(regions.description(church, "de") != null)
        assertEquals(emptyList<OfflineRegion>(), damaged)
        // nothing in Köln's box
        installed = listOf(far)
        assertEquals(null, regions.description(church, "de"))
        assertEquals(emptyList<OfflineRegion>(), damaged)
    }

    @Test
    fun `the place card's text comes from the next region where one is damaged`() {
        val bad = region.copy(id = "bad")
        val noDocs = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(noDocs, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(noDocs.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("DELETE FROM doc")
        }
        installed = listOf(bad, region)
        val damaged = ArrayList<OfflineRegion>()
        val regions = OfflineSearchRegions({ installed }, { if (it.id == "bad") noDocs else fixture }, onDamaged = { damaged += it })
        val church = org.openwebmap.app.core.model.Place(
            id = "W29274390", name = "Stiftskirche St. Georg", lngLat = org.openwebmap.app.core.geo.LngLat(9.0560, 48.5201),
            osmType = "way", osmId = 29274390,
        )
        assertTrue(regions.description(church, "de") != null)
        assertEquals(listOf(bad), damaged)
        // one whose Wikipedia texts can't be read (the place is found there): the next one
        val noWiki = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(noWiki, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(noWiki.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("DROP TABLE wiki")
            it.execSQL("CREATE TABLE wiki (id INTEGER PRIMARY KEY, other BLOB)")
        }
        val wikiless = region.copy(id = "wikiless")
        installed = listOf(wikiless, region)
        val next = OfflineSearchRegions({ installed }, { if (it.id == "wikiless") noWiki else fixture })
        assertTrue(next.description(church, "de") != null)
        // one whose text doesn't inflate: dropped, as other damage, and the next one answers
        val badText = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(badText, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(badText.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("UPDATE wiki SET z = x'0001020304'")
        }
        val texts = region.copy(id = "texts")
        installed = listOf(texts, region)
        val dropped = ArrayList<OfflineRegion>()
        val third = OfflineSearchRegions({ installed }, { if (it.id == "texts") badText else fixture }, onDamaged = { dropped += it })
        // A speculative read can skip damage, but may not delete a download.
        assertEquals(region, third.preview(church.copy(tags = mapOf("wikidata" to "Q875952")), "de")?.region)
        assertTrue(dropped.isEmpty())
        assertTrue(third.description(church, "de") != null)
        assertEquals(listOf(texts), dropped)
    }

    /** A copy of the fixture that opens, but whose documents don't inflate. */
    private fun damagedCopy(): File = File.createTempFile("damaged", ".search.sqlite").apply {
        deleteOnExit()
        fixture.copyTo(this, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("UPDATE doc SET z = x'0001020304'")
        }
    }

    @Test
    fun `a region whose index turns out damaged while searching is closed, dropped and not tried again for a while`() {
        val bad = region.copy(id = "bad")
        val badFile = damagedCopy()
        installed = listOf(bad, region)
        val damaged = ArrayList<OfflineRegion>()
        val regions = OfflineSearchRegions({ installed }, { if (it.id == "bad") badFile else fixture }, nowMs = { now }, onDamaged = { damaged += it })
        val geocoder = org.openwebmap.app.core.offline.search.OfflineGeocoder(regions)
        // a reverse lookup of a kind (its hits come from the records; the damage shows when they
        // are merged and written): the healthy region answers
        val near = geocoder.answer("/reverse", listOf("lon" to "9.0536", "lat" to "48.5203", "osm_tag" to "amenity:pharmacy", "radius" to "1", "limit" to "5"))
        assertEquals(200, near.status)
        assertTrue(near.body, near.body.contains("pharmacy"))
        assertEquals(listOf(bad), damaged)
        // … and searches go on without it
        val found = geocoder.answer("/api", listOf("q" to "Stiftskirche"))
        assertEquals(200, found.status)
        assertTrue(found.body.contains("Stiftskirche St. Georg"))
        // not opened again within the minute (the store drops it meanwhile)
        assertEquals(listOf(region), regions.available())
        assertEquals(1, regions.use { it.size })
        assertEquals(listOf(bad), damaged)
    }

    @Test
    fun `only damage drops an index, not a bug of ours`() {
        val damaged = ArrayList<OfflineRegion>()
        val regions = OfflineSearchRegions({ installed }, { fixture }, onDamaged = { damaged += it })
        regions.use { engines -> regions.failed(engines.single(), IllegalStateException("a bug")) }
        assertEquals(emptyList<OfflineRegion>(), damaged)
        assertEquals(1, regions.use { it.size })
        regions.use { engines -> regions.failed(engines.single(), RuntimeException("wrapped", java.util.zip.DataFormatException("bad block"))) }
        assertEquals(listOf(region), damaged)
        assertEquals(0, regions.use { it.size })
    }
}
