package org.openwebmap.app.car

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.AppContainer
import org.openwebmap.app.OwmApp
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.encodeRegions
import org.openwebmap.app.testing.RegionServer
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import java.io.File

/**
 * Which downloaded map the car draws from, as things change around it: the car's map asks
 * again on every change of `offlineMapChanges` (`OwmCarSession`).
 */
@RunWith(RobolectricTestRunner::class)
class OfflineMapChangesTest {
    private val app: OwmApp get() = ApplicationProvider.getApplicationContext()
    private val koeln = OfflineRegion("koeln", "Köln", listOf(6.8, 50.85, 7.1, 51.05), mapBytes = 5, routingBytes = 7, built = "20261128T130623Z")
    private val berlin = LngLat(13.4, 52.52)

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun installedRegion(): File {
        // a region on the phone, as a download leaves it
        val dir = File(app.cacheDir, "offline-map-test").apply {
            deleteRecursively()
            mkdirs()
        }
        File(dir, "${koeln.files}.pmtiles").writeText("map!!")
        File(dir, "${koeln.files}.routing.tar").writeText("routing")
        File(dir, "installed.json").writeText(encodeRegions(listOf(koeln)))
        return dir
    }

    @Test
    fun `the car returns to the larger region after a smaller one arrived between fixes`() {
        val dir = installedRegion()
        val server = RegionServer().apply { arrive.complete(true) }
        val location = FakeLocation(at = LngLat(6.96, 50.94))
        val container = AppContainer(app, server, location, onlineOverride = true, offlineDirOverride = dir)
        container.settings.update { it.copy(offline = true) }
        val centre = koeln.copy(id = "centre", bbox = listOf(6.94, 50.92, 6.98, 50.96))
        val cityMap = container.offline.mapFile(koeln).path
        val centreMap = container.offline.mapFile(centre).path
        val seen = ArrayList<String?>()
        val job = container.scope.launch { container.offlineMapChanges.collect { seen += it } }
        try {
            idle()
            assertEquals(listOf(cityMap), seen)
            container.offline.start(centre)
            runBlocking { withTimeout(30_000) { container.offline.download.first { it == null || it.problem != null } } }
            idle()
            assertEquals(listOf(cityMap, centreMap), seen)

            location.emit(Fix(LngLat(7.05, 50.94), speedMps = 10.0, accuracyM = 5.0))
            idle()
            assertEquals(listOf(cityMap, centreMap, cityMap), seen)
        } finally {
            job.cancel()
        }
    }

    @Test
    fun `the map file follows the first position, offline mode and the regions on the phone`() {
        val dir = installedRegion()
        val map = File(dir, "${koeln.files}.pmtiles").path

        // the car connects in a garage: no position yet
        val location = FakeLocation(at = null)
        val container = AppContainer(app, FakeHttp(), location, onlineOverride = true, offlineDirOverride = dir)
        val seen = ArrayList<String?>()
        val job = container.scope.launch { container.offlineMapChanges.collect { seen += it } }
        idle()
        assertEquals(listOf<String?>(null), seen)

        // offline mode is switched on on the phone: nothing to draw from without a position
        container.settings.update { it.copy(offline = true) }
        idle()
        assertEquals(listOf<String?>(null), seen)
        // the first position, in the region: its map
        location.emit(Fix(COLOGNE, speedMps = 0.0, accuracyM = 5.0))
        idle()
        assertEquals(listOf(null, map), seen)
        // every further position in it changes nothing
        location.emit(Fix(RUDOLFPLATZ.lngLat, speedMps = 10.0, accuracyM = 5.0))
        idle()
        assertEquals(2, seen.size)
        // out of the region: still its map (the nearest there is; the server's shows nothing)
        location.emit(Fix(berlin, speedMps = 10.0, accuracyM = 5.0))
        idle()
        location.emit(Fix(COLOGNE, speedMps = 10.0, accuracyM = 5.0))
        idle()
        assertEquals(listOf(null, map), seen)
        // offline mode off again (and a connection): the server's map
        container.settings.update { it.copy(offline = false) }
        idle()
        assertEquals(listOf(null, map, null), seen)
        // the region is deleted while offline
        container.settings.update { it.copy(offline = true) }
        idle()
        val deletion = container.offline.delete("koeln")!!
        // the files go on another thread: once that work is done, the list on the phone has
        // changed and the car's map has been told (seeing the list empty is not enough: the
        // list changes a moment before the map is told)
        runBlocking { withTimeout(30_000) { deletion.join() } }
        idle()
        assertEquals(listOf(null, map, null, map, null), seen)
        job.cancel()
    }
}
