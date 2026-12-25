package org.openwebmap.app.data

import android.content.Context
import android.util.AtomicFile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.openwebmap.app.core.api.SavedConnection
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.tidyHidden
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException

@Serializable
data class Places(
    val saved: List<SavedPlace> = emptyList(),
    val recent: List<Place> = emptyList(),
    /** The lists switched off on the map, by name ("": the places on none). Only of this device: no export has them. */
    val hiddenLists: Set<String> = emptySet(),
    /** The pinned trips, with the user's names for them (core/text/Pins.kt). */
    val trips: List<String> = emptyList(),
    /** The connections saved for their day (core/api/Connections.kt). */
    val connections: List<SavedConnection> = emptyList(),
)

/**
 * Saved places, pinned trips, saved connections and recent destinations, in one small JSON file in the app's private storage
 * (never sent anywhere, and left out of cloud backups: see data_extraction_rules.xml).
 */
class PlaceStore(context: Context, private val scope: CoroutineScope) {
    private val file = AtomicFile(File(context.filesDir, "places.json"))
    private val unreadable = File(context.filesDir, "places-unreadable.json")
    private val json = Json { ignoreUnknownKeys = true }
    private val writing = Mutex()
    private val _places = MutableStateFlow(read())
    val places: StateFlow<Places> = _places.asStateFlow()

    /** What the user saved, as it is in the file. */
    private var stored = kept(_places.value)
    private val _notStored = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    /** Changed saved places, trips or connections couldn't be written (a full disk): they last until the app ends. */
    val notStored: Flow<Unit> = _notStored

    private fun read(): Places = try {
        json.decodeFromString<Places>(file.readFully().decodeToString()).let { it.copy(hiddenLists = tidyHidden(it.hiddenLists, it.saved)) }
    } catch (_: FileNotFoundException) {
        Places() // no file yet
    } catch (_: IOException) {
        setAside()
    } catch (_: IllegalArgumentException) {
        setAside()
    }

    /** Starts empty rather than not at all, but the next change must not overwrite the only copy. */
    private fun setAside(): Places {
        file.baseFile.renameTo(unreadable)
        return Places()
    }

    private fun kept(places: Places) = Triple(places.saved, places.trips, places.connections)

    fun update(change: (Places) -> Places) {
        // A map label resolving to an unsaved place often leaves the list unchanged.
        val before = _places.getAndUpdate(change)
        if (_places.value === before) return
        scope.launch(Dispatchers.IO) {
            // one writer at a time, always with the newest state
            writing.withLock {
                val now = _places.value
                val bytes = json.encodeToString(now).encodeToByteArray()
                // a full disk must not take the app down: the places stay in memory, and the
                // next change writes them again
                val out = try {
                    file.startWrite()
                } catch (_: IOException) {
                    if (kept(now) != stored) _notStored.tryEmit(Unit)
                    return@withLock
                }
                try {
                    out.write(bytes)
                    file.finishWrite(out)
                    stored = kept(now)
                } catch (_: IOException) {
                    file.failWrite(out)
                    if (kept(now) != stored) _notStored.tryEmit(Unit)
                }
            }
        }
    }
}
