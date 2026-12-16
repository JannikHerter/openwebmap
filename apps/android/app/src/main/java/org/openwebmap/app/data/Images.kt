package org.openwebmap.app.data

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.isProxiedImage

/**
 * Photos of places, from our own server's image proxy (never from a third party: ADR 0005).
 * Decoded no larger than they are shown, and the last few kept in memory.
 */
class Images(private val http: Http, cacheBytes: Int = 12 * 1024 * 1024) {
    private val cache = object : LruCache<String, Bitmap>(cacheBytes) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    /** The image behind a proxy path, at most `maxPx` wide or high; null if there is none. */
    suspend fun load(path: String, maxPx: Int): Bitmap? {
        if (!isProxiedImage(path)) return null
        val key = "$maxPx|$path"
        cache.get(key)?.let { return it }
        val bytes = http.getBytes(path) ?: return null
        val bitmap = withContext(Dispatchers.Default) { decode(bytes, maxPx) } ?: return null
        // A street panorama can exceed the entire budget. Putting it in the LRU would evict
        // every thumbnail before the panorama itself went out.
        if (bitmap.byteCount <= cache.maxSize()) cache.put(key, bitmap)
        return bitmap
    }

    private fun decode(bytes: ByteArray, maxPx: Int): Bitmap? = runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxPx) sample *= 2
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
    }.getOrNull()
}
