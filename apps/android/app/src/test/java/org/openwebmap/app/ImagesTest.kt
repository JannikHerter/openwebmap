package org.openwebmap.app

import android.graphics.Bitmap
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.timeline.PhoneOnly
import org.openwebmap.app.data.Images
import java.io.ByteArrayOutputStream

@RunWith(AndroidJUnit4::class)
class ImagesTest {
    private fun png() = ByteArrayOutputStream().apply {
        Bitmap.createBitmap(32, 16, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, this)
    }.toByteArray()

    @Test
    fun signedImagesStayWithTheirServerWhileScrollingOrWaitingForBytes() = runBlocking {
        val first = "https://example.org/maps"
        val second = "https://example.org/other"
        val thumb = "/api/places/v1/image/thumb"
        val next = "/api/places/v1/image/next"
        val reply = CompletableDeferred<ByteArray>()
        val requests = mutableListOf<String?>()
        val http = object : Http by PhoneOnly {
            override var serverUrl = first
            override suspend fun getBytes(pathAndQuery: String, maxBytes: Int, server: String?): ByteArray {
                requests += server
                return if (pathAndQuery == next) reply.await() else png()
            }
        }
        val images = Images(http)
        val cached = checkNotNull(images.load(thumb, 4, first))
        val pending = async(start = CoroutineStart.UNDISPATCHED) { images.load(next, 4, first) }
        http.serverUrl = second
        reply.complete(png())
        assertNull(pending.await())
        // An old card scrolls into view while a second activity has changed the server.
        assertNull(images.load(thumb, 4, first))
        assertNull(images.load(next, 4, first))
        assertNotSame(cached, checkNotNull(images.load(thumb, 4, second)))
        assertEquals(listOf(first, first, second), requests)
    }

    @Test
    fun panoramaLargerThanCacheKeepsThumbnails() = runBlocking {
        // A small budget lets us exercise real Android decoding without allocating a 32 MiB panorama.
        val budget = 512
        val png = png()
        val requests = ArrayList<String>()
        val http = object : Http by PhoneOnly {
            override suspend fun getBytes(pathAndQuery: String, maxBytes: Int, server: String?): ByteArray {
                requests += pathAndQuery
                return png
            }
        }
        val images = Images(http, cacheBytes = budget)
        val thumb = "/api/places/v1/image/thumb"
        val panorama = "/api/places/v1/image/panorama"
        val small = checkNotNull(images.load(thumb, 4))
        assertTrue(small.byteCount <= budget)
        assertTrue(checkNotNull(images.load(panorama, 32)).byteCount > budget)
        assertSame(small, images.load(thumb, 4))
        assertEquals(listOf(thumb, panorama), requests)
    }
}
