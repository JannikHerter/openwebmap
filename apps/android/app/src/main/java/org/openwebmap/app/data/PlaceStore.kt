package org.openwebmap.app.data

import android.content.Context
import android.util.AtomicFile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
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
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.SavedPlace
import java.io.File
import java.io.IOException

@Serializable
data class Places(val saved: List<SavedPlace> = emptyList(), val recent: List<Place> = emptyList())

/**
 * Saved places and recent destinations, in one small JSON file in the app's private storage
 * (never sent anywhere, and left out of cloud backups: see data_extraction_rules.xml).
 */
class PlaceStore(context: Context, private val scope: CoroutineScope) {
    private val file = AtomicFile(File(context.filesDir, "places.json"))
    private val json = Json { ignoreUnknownKeys = true }
    private val writing = Mutex()
    private val _places = MutableStateFlow(read())
    val places: StateFlow<Places> = _places.asStateFlow()

    private fun read(): Places = try {
        json.decodeFromString(file.readFully().decodeToString())
    } catch (_: Exception) {
        // no file yet, or one we can't read: start empty rather than not start
        Places()
    }

    fun update(change: (Places) -> Places) {
        // A map label resolving to an unsaved place often leaves the list unchanged.
        val before = _places.getAndUpdate(change)
        if (_places.value === before) return
        scope.launch(Dispatchers.IO) {
            // one writer at a time, always with the newest state
            writing.withLock {
                val bytes = json.encodeToString(_places.value).encodeToByteArray()
                // a full disk must not take the app down: the places stay in memory, and the
                // next change writes them again
                val out = try {
                    file.startWrite()
                } catch (_: IOException) {
                    return@withLock
                }
                try {
                    out.write(bytes)
                    file.finishWrite(out)
                } catch (_: IOException) {
                    file.failWrite(out)
                }
            }
        }
    }
}
