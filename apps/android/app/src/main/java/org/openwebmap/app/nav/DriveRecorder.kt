package org.openwebmap.app.nav

import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import org.openwebmap.app.BuildConfig
import org.openwebmap.app.core.nav.DriveLine
import org.openwebmap.app.core.nav.DriveLog
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.data.DriveStore
import org.openwebmap.app.location.ageMs
import java.io.IOException

/** Writes the navigation under way into the store, for the phone and the car alike. On the main thread. */
class DriveRecorder(private val scope: CoroutineScope, private val store: DriveStore, private val language: () -> String) {
    private class Recording(val state: StateFlow<NavState?>, val log: DriveLog, val lines: Channel<DriveLine>, val watch: Job)

    private var current: Recording? = null

    fun begin(state: StateFlow<NavState?>) {
        // the phone's clock may be set during the drive: count on from its time now
        val startedAt = System.currentTimeMillis()
        val since = SystemClock.elapsedRealtime()
        val lines = Channel<DriveLine>(Channel.UNLIMITED)
        val log = DriveLog(
            BuildConfig.VERSION_NAME, language(),
            now = { startedAt + SystemClock.elapsedRealtime() - since },
            ageMs = { it.ageMs() },
            write = { lines.trySend(it) },
        )
        scope.launch(Dispatchers.IO) { save(startedAt, lines) }
        // Not `immediate`: the session sets a new route and why it took it one after the other,
        // and both belong together.
        val watch = scope.launch(Dispatchers.Main) { state.filterNotNull().collect(log::on) }
        current = Recording(state, log, lines, watch)
    }

    private suspend fun save(startedAt: Long, lines: Channel<DriveLine>) {
        try {
            store.create(startedAt).use { file -> for (line in lines) file.write(line) }
        } catch (e: IOException) {
            // (a full phone: the drive goes on without its record)
            Log.w("OpenWebMap", "drive not recorded", e)
            lines.cancel()
        }
    }

    /** Before the session ends, or starts another trip: its last state is the drive's. */
    fun end() {
        val recording = current ?: return
        current = null
        recording.watch.cancel()
        recording.state.value?.let(recording.log::on)
        recording.log.end()
        recording.lines.close()
    }
}
