package org.openwebmap.app.data

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import java.net.InetSocketAddress
import java.util.concurrent.Executors

/** Parts of a tile archive (the terrain, for contour lines) from a real (local) HTTP server. */
class RangeReadTest {
    private val content = ByteArray(10_000) { (it % 251).toByte() }
    private lateinit var server: HttpServer
    private val pool = Executors.newCachedThreadPool()

    /** "range" (as asked), "whole" (ignores `Range`), "wrong" (another part than asked). */
    @Volatile
    private var behaviour = "range"
    private lateinit var api: OkHttpApi

    @Before
    fun startServer() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = pool
        server.createContext("/") { exchange ->
            exchange.use {
                if (it.requestURI.path != "/tiles/terrain.pmtiles") {
                    it.sendResponseHeaders(404, -1)
                    return@createContext
                }
                val (from, to) = it.requestHeaders.getFirst("Range")!!.removePrefix("bytes=").split("-").map(String::toInt)
                when (behaviour) {
                    "whole" -> {
                        it.sendResponseHeaders(200, content.size.toLong())
                        it.responseBody.write(content)
                    }
                    else -> {
                        val start = if (behaviour == "wrong") from + 1 else from
                        it.responseHeaders.add("Content-Range", "bytes $start-${to}/${content.size}")
                        it.sendResponseHeaders(206, (to - start + 1).toLong())
                        it.responseBody.write(content, start, to - start + 1)
                    }
                }
            }
        }
        server.start()
        api = OkHttpApi { "http://127.0.0.1:${server.address.port}" }
    }

    @After
    fun stopServer() {
        server.stop(0)
        pool.shutdownNow()
    }

    @Test
    fun `reads the part asked for`() = runBlocking {
        assertArrayEquals(content.copyOfRange(0, 127), api.getRange("/tiles/terrain.pmtiles", 0, 127))
        assertArrayEquals(content.copyOfRange(5000, 5100), api.getRange("/tiles/terrain.pmtiles", 5000, 100))
    }

    @Test
    fun `a server that sends the whole file or another part gives nothing`() = runBlocking {
        behaviour = "whole"
        assertNull(api.getRange("/tiles/terrain.pmtiles", 5000, 100))
        behaviour = "wrong"
        assertNull(api.getRange("/tiles/terrain.pmtiles", 5000, 100))
    }

    @Test
    fun `only tile archives of the server`() = runBlocking {
        assertNull(api.getRange("/api/route", 0, 10))
        assertNull(api.getRange("/tiles/../api/x.pmtiles", 0, 10))
        assertNull(api.getRange("/tiles/terrain.pmtiles", 0, 0))
    }
}
