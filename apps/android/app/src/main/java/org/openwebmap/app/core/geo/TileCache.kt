package org.openwebmap.app.core.geo

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/**
 * Neighbouring map tiles often need the same DEM or PMTiles directory at once. Share the
 * first read, keep only successful results (including a missing tile), and let different
 * keys load in parallel. In-progress reads don't count towards the LRU limit.
 */
internal class TileCache<K, V>(capacity: Int) {
    private val values = object : LinkedHashMap<K, V>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>?) = size > capacity
    }
    private val pending = HashMap<K, CompletableDeferred<V>>()

    suspend fun get(key: K, read: suspend () -> V): V {
        while (true) {
            var owner = false
            val load = synchronized(values) {
                if (values.containsKey(key)) return values.getValue(key)
                pending[key] ?: CompletableDeferred<V>().also {
                    owner = true
                    pending[key] = it
                }
            }
            if (owner) {
                val result = runCatching { read() }
                synchronized(values) {
                    pending.remove(key)
                    result.onSuccess { values[key] = it }
                }
                result.fold(load::complete, load::completeExceptionally)
                return result.getOrThrow()
            }
            try {
                return load.await()
            } catch (_: CancellationException) {
                // A pan can cancel the first requester while the new viewport still needs it.
                currentCoroutineContext().ensureActive()
            }
        }
    }
}
