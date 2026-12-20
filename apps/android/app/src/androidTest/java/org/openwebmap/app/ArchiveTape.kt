package org.openwebmap.app

import android.graphics.Bitmap
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Dispatcher
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.openwebmap.app.core.geo.PmTilesReader
import org.openwebmap.app.core.geo.parsePmHeader
import org.openwebmap.app.data.baselineMapHttpClient
import org.openwebmap.app.data.mapHttpClient
import org.openwebmap.app.map.ContourCalls
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.asinh
import kotlin.math.tan

// Temporary, for an explicitly selected Android UI workflow. Record only the static
// archive pieces used by the Cologne views, once, then serve them from memory in both arms.
class ArchiveTape {
    private val source = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()
    private val output = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let {
        File(it).mkdirs()
        File(it, "ranges.txt").apply { writeText("") }
    }

    @Synchronized fun log(s: String) {
        Log.i("RangeProof", s)
        output?.appendText(s + "\n")
    }

    fun snapshot(name: String, bitmap: Bitmap) {
        val directory = output?.parentFile ?: return
        File(directory, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private data class Block(val start: Long, val bytes: ByteArray, val size: Long, val etag: String)
    private val data = ConcurrentHashMap<String, Block>()
    private val tags = ConcurrentHashMap<String, String>()
    private val failure = AtomicReference<Throwable>()
    val blocks: Int get() = data.size

    fun checkOk() {
        failure.get()?.let { throw AssertionError("problem replaying archive", it) }
    }

    private fun block(name: String, first: Long, last: Long): Block {
        require(name in setOf("basemap.pmtiles", "shields.pmtiles", "overlays.pmtiles", "world-low.pmtiles"))
        val short = last < 20480L
        val start = if (short) 0L else first
        val end = if (short) 20479L else last
        val range = "$start-$end"
        return data.computeIfAbsent("$name $range") {
            check(data.size < 180)
            val request = Request.Builder().url("https://openwebmap.org/tiles/$name")
                .header("Range", "bytes=$range").build()
            source.newCall(request).execute().use { r ->
                check(r.code == 206 && r.header("Cache-Control") == "public, max-age=86400") { "record $name $range ${r.code}" }
                val etag = checkNotNull(r.header("ETag"))
                check(tags.putIfAbsent(name, etag) in listOf(null, etag))
                val total = checkNotNull(r.header("Content-Range")).substringAfter('/').toLong()
                check(r.header("Content-Range") == "bytes $range/$total")
                check(r.body!!.contentLength() == end - start + 1 && end - start < 1_000_000)
                Block(start, r.body!!.bytes(), total, etag)
            }
        }
    }

    // Locate the exact detailed tile under the map's target, independent of Native.
    suspend fun detailOffset(z: Int): Long {
        var offset = -1L
        val archive = PmTilesReader { start, length ->
            val part = block("basemap.pmtiles", start, start + length - 1)
            val index = (start - part.start).toInt()
            offset = start
            part.bytes.copyOfRange(index, index + length)
        }
        val width = 1 shl z
        val x = ((COLOGNE.lon + 180) / 360 * width).toInt()
        val y = ((1 - asinh(tan(COLOGNE.lat * PI / 180)) / PI) * width / 2).toInt()
        checkNotNull(archive.tile(z, x, y))
        check(offset >= archive.header().tileDataOffset)
        log("TARGET $z/$x/$y $offset")
        return offset
    }

    inner class Trial(val label: String, val rtt: Long, val target: Long) {
        private val count = AtomicInteger()
        private val bytes = AtomicLong()
        private val firstRequest = AtomicLong()
        private val lastTile = AtomicLong()
        private val attempted = AtomicLong()
        private val frames = ConcurrentLinkedQueue<Long>()
        private val completed = ConcurrentLinkedQueue<String>()
        private var busyUntil = 0L
        private val detail = AtomicLong()
        private lateinit var dispatcher: Dispatcher

        fun hasDetail() = detail.get() > 0

        suspend fun drain() {
            val ready = CompletableDeferred<Unit>()
            dispatcher.idleCallback = Runnable { ready.complete(Unit) }
            try {
                if (dispatcher.runningCallsCount() + dispatcher.queuedCallsCount() > 0) {
                    withTimeout(30_000) { ready.await() }
                }
            } finally { dispatcher.idleCallback = null }
        }

        fun fullFrame() {
            frames.add(System.nanoTime())
        }

        fun reset() {
            count.set(0)
            bytes.set(0)
            firstRequest.set(0)
            lastTile.set(0)
            detail.set(0)
            attempted.set(0)
            frames.clear()
            completed.clear()
        }

        // HTTP concurrency, 120 ms RTT and a shared 12 Mbit/s downlink.
        @Synchronized private fun transfer(length: Int): Long {
            val now = System.nanoTime()
            busyUntil = maxOf(now + rtt * 1_000_000, busyUntil) + length * 1_000_000L / 1500
            return (busyUntil - now + 999_999) / 1_000_000
        }

        private fun guard(chain: Interceptor.Chain, verify: Boolean): Response {
            val request = chain.request()
            val name = request.url.pathSegments.last()
            val requested = request.header("Range")!!.substringAfter('=')
            val (first, last) = requested.split('-').map(String::toLong)
            if (!verify) firstRequest.compareAndSet(0, System.nanoTime())
            try {
                val block = block(name, first, last)
                val len = (last - first + 1).toInt()
                val offset = (first - block.start).toInt()
                val content = block.bytes.copyOfRange(offset, offset + len)
                val range = "bytes $requested/${block.size}"
                if (verify) {
                    val response = chain.proceed(request)
                    response.use {
                        check(it.code == 206 && it.header("ETag") == block.etag && it.header("Content-Range") == range)
                        check(it.header("Content-Length") == len.toString())
                        val actual = it.body!!.bytes()
                        check(actual.contentEquals(content)) { "byte mismatch $name $range" }
                        if (name == "basemap.pmtiles" && first >= parsePmHeader(block(name, 0, 126).bytes).tileDataOffset) {
                            lastTile.set(System.nanoTime())
                            if (first == target) detail.compareAndSet(0, System.nanoTime())
                        }
                        completed.add("$name $requested")
                        return it.newBuilder().body(actual.toResponseBody()).build()
                    }
                }
                count.incrementAndGet()
                attempted.addAndGet(len.toLong())
                runBlocking { delay(transfer(len)) }
                if (chain.call().isCanceled()) throw IOException("cancelled")
                bytes.addAndGet(len.toLong())
                return Response.Builder().request(request).protocol(Protocol.HTTP_2).code(206).message("Partial Content")
                    .receivedResponseAtMillis(System.currentTimeMillis())
                    .header("Content-Range", range).header("Content-Length", len.toString())
                    .header("Cache-Control", "public, max-age=86400").header("ETag", block.etag)
                    .header("Vary", "Accept-Encoding").body(content.toResponseBody()).build()
            } catch (e: Throwable) {
                if (!chain.call().isCanceled() && failure.compareAndSet(null, e)) log("ERROR $name $requested ${e.stackTraceToString()}")
                throw IOException(e)
            }
        }

        fun install(container: AppContainer, after: Boolean) {
            val server = { container.settings.serverUrl }
            val versions = container.archiveVersions
            val client = if (after) mapHttpClient(server, versions) else baselineMapHttpClient(server, versions)
            val builder = client.newBuilder()
            dispatcher = client.dispatcher
            builder.interceptors().add(0, Interceptor { guard(it, true) })
            builder.addInterceptor { guard(it, false) }
            container.testMapHttp = ContourCalls(builder.build()) { error("unexpected contour") }
        }

        fun visible(stage: String, start: Long, visible: Long?, size: Int, hash: Int, sampled: Int) {
            val first = firstRequest.get()
            val tile = detail.get()
            fun diff(at: Long?, since: Long) = if (at == null || at == 0L || since <= 0L || at < since) -1 else (at - since) / 1_000_000
            log("DETAIL $label $stage ${diff(visible,start)} ${diff(visible,first)} ${diff(tile,start)} ${diff(tile,first)} $size $hash $sampled")
        }

        fun report(stage: String, end: Long, start: Long, features: String, initial: Int) {
            checkOk()
            val first = firstRequest.get()
            val waitMs = (end - start) / 1_000_000
            val fromRequest = if (first == 0L) 0L else (end - first) / 1_000_000
            val distinct = completed.toSortedSet()
            log("RESULT $label $stage $waitMs $fromRequest ${count.get()} ${bytes.get()} ${completed.size} ${distinct.size} ${distinct.hashCode()} ${blocks-initial} $features")
            val last = lastTile.get()
            val draw = frames.firstOrNull { it >= maxOf(start, last) && it <= end }
            val frameMs = if (draw == null) -1 else (draw - start) / 1_000_000
            val baseMs = if (last == 0L || first == 0L) -1 else (last - first) / 1_000_000
            log("DRAW $label $stage $frameMs $baseMs ${attempted.get()} ${frames.size}")
            if (label.startsWith("0-") && stage == "cold") log("COVER $label $distinct")
        }
    }
}
