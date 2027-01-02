package org.openwebmap.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.nav.DriveEnd
import org.openwebmap.app.core.nav.DrivePosition
import org.openwebmap.app.core.nav.DriveStart

class DriveStoreTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val store by lazy { DriveStore(java.io.File(folder.root, "drives")) }

    private fun start(at: Long) = DriveStart(
        at, version = 1, app = "1.0", mode = TravelMode.CAR, options = RouteOptions(),
        waypoints = listOf(DriveStart.Waypoint("Koelnmesse", LngLat(6.98, 50.94))), arrivesAt = at + 600_000,
    )

    @Test
    fun listsDrivesThatAreOverTheNewestFirst() {
        assertEquals(emptyList<Any>(), store.list())
        store.create(1_000).use {
            it.write(start(1_000))
            // longer than what is read of the end of a file
            repeat(200) { i -> it.write(DrivePosition(2_000L + i, 6.9, 50.9, arrivesAt = 700_000)) }
            it.write(DriveEnd(900_000, arrived = true, arrivesAt = 900_000))
        }
        store.create(5_000).use {
            it.write(start(5_000))
            it.write(DrivePosition(6_000, 6.9, 50.9, arrivesAt = 605_000))
        }
        // the app was ended while it wrote
        store.file("5000").appendText("{\"type\":\"position\",\"at\":70")
        val running = store.create(9_000)
        running.write(start(9_000))

        val drives = store.list()
        assertEquals(listOf("5000", "1000"), drives.map { it.id })
        assertEquals(listOf(0.0, 299.0), drives.map { it.lateS })
        assertEquals(listOf(false, true), drives.map { it.arrived })
        assertEquals(202, store.read("1000").size)

        // what is being recorded stays
        store.deleteAll()
        running.close()
        assertEquals(listOf("9000"), store.list().map { it.id })
        store.delete("9000")
        assertFalse(store.file("9000").exists())
    }
}
