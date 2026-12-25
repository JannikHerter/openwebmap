package org.openwebmap.app.data

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.api.MotisItinerary
import org.openwebmap.app.core.api.MotisLeg
import org.openwebmap.app.core.api.SavedConnection
import org.openwebmap.app.core.model.SavedPlace
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class PlaceStoreTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val file = File(context.filesDir, "places.json")
    private val scope = CoroutineScope(Dispatchers.IO)

    private fun places(n: Int) = List(n) { SavedPlace(Place(id = "n$it", name = "P$it", lngLat = LngLat(6.9, 50.9))) }

    private fun written() = runBlocking { withTimeout(30_000) { scope.coroutineContext.job.children.toList().joinAll() } }

    @Test
    fun `says when the places could not be written, and writes them with the next change`() = runBlocking {
        val store = PlaceStore(context, scope)
        val told = async(start = CoroutineStart.UNDISPATCHED) { store.notStored.first() }
        // a folder where AtomicFile writes first: like a full disk, it throws
        val blocked = File(context.filesDir, "places.json.new")
        assertTrue(blocked.mkdirs())
        store.update { it.copy(saved = places(1)) }
        withTimeout(30_000) { told.await() }
        assertEquals(places(1), store.places.value.saved)
        assertTrue(blocked.delete())
        store.update { it.copy(saved = places(2)) }
        written()
        assertEquals(places(2), PlaceStore(context, scope).places.value.saved)
    }

    @Test
    fun `keeps the pinned trips and saved connections, and reads a file from before there were any`() {
        file.writeText("""{"saved":[{"place":{"id":"n1","name":"P1","lngLat":{"lon":6.9,"lat":50.9}}}]}""")
        val store = PlaceStore(context, scope)
        assertEquals("P1", store.places.value.saved.single().place.name)
        assertEquals(emptyList<String>(), store.places.value.trips)
        assertEquals(emptyList<SavedConnection>(), store.places.value.connections)
        val connection = SavedConnection("Friday", "dir=;7%2C51&mode=transit", MotisItinerary(legs = listOf(MotisLeg(tripId = "a", gone = true))), 1)
        store.update { it.copy(trips = listOf("dir=;7%2C51&title=Work"), connections = listOf(connection)) }
        written()
        assertEquals(store.places.value, PlaceStore(context, scope).places.value)
    }

    @Test
    fun `a file it can't read is kept aside, not overwritten`() {
        file.writeText("""{"saved":[{"place":{"id":"n1","na""")
        val store = PlaceStore(context, scope)
        store.update { it.copy(saved = places(1)) }
        written()
        assertEquals("""{"saved":[{"place":{"id":"n1","na""", File(context.filesDir, "places-unreadable.json").readText())
    }
}
