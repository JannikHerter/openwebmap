package org.openwebmap.app.data

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.core.api.LezZones
import java.io.ByteArrayOutputStream
import java.net.InetSocketAddress
import java.util.Base64
import java.util.zip.GZIPOutputStream

/** The zones file from servers with and without its Brotli copy. */
class ZonesEncodingTest {
    private val json = """{"type":"FeatureCollection","features":[{"type":"Feature",""" +
        """"properties":{"name":"Umweltzone Köln","sticker":"green"},""" +
        """"geometry":{"type":"Polygon","coordinates":[[[6.9,50.9],[7,50.9],[7,51],[6.9,50.9]]]}}]}"""

    /** [json], compressed with Node's zlib. */
    private val copy = Base64.getDecoder().decode(
        "G8wAIJwFdlta2noPgikMxVkF/20z9ZdFNGwrdWXpYzws5wQnDDGXbIdbh6Wrb+To5DINxOIwL7hmASXYUkk1veHxKmXZBCfblO7g" +
        "J1EbgSBwKwQdBCGwUUKVp/3m886x81e//qcNoPfgUa03m2Mhdd7dVyXuu/GHpDOGI8WSLn/kUlQM/w4=",
    )
    private lateinit var server: HttpServer
    private var encoding = "br"
    private var accepted = ""

    @Before
    fun startServer() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/tiles/lez.geojson") { exchange ->
            exchange.use {
                accepted = it.requestHeaders.getFirst("Accept-Encoding")
                val body = when (encoding) {
                    "br" -> copy
                    "gzip" -> ByteArrayOutputStream().also { out -> GZIPOutputStream(out).use { gz -> gz.write(json.toByteArray()) } }.toByteArray()
                    else -> json.toByteArray()
                }
                if (encoding.isNotEmpty()) it.responseHeaders.add("Content-Encoding", encoding)
                it.sendResponseHeaders(200, body.size.toLong())
                it.responseBody.write(body)
            }
        }
        server.start()
    }

    @After
    fun stopServer() = server.stop(0)

    @Test
    fun `reads the zones however the server compresses them`() = runBlocking {
        val base = "http://127.0.0.1:${server.address.port}"
        for (sent in listOf("br", "gzip", "")) {
            encoding = sent
            assertEquals(json, OkHttpApi { base }.send("GET", "/tiles/lez.geojson").body)
            val zone = LezZones(OkHttpApi { base }) { base }.all().single()
            assertEquals("Umweltzone Köln" to "green", zone.name to zone.sticker)
            assertEquals("br,gzip", accepted)
        }
    }
}
