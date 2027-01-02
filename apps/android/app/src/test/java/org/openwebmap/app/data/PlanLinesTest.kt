package org.openwebmap.app.data

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.zip.GZIPOutputStream

/** A plan whose first trips come before the rest of it (apps/transit/src/server.ts `inTwoLines`). */
class PlanLinesTest {
    /** What `getLines` gave to its caller, in order; `rest` is sent only once the first line was read. */
    private fun read(type: String, first: String, rest: String?): List<String> {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val seen = CountDownLatch(if (rest != null && type == "application/jsonl") 1 else 0)
        server.createContext("/api/transit/v6/plan") { exchange ->
            exchange.use {
                it.responseHeaders.add("Content-Type", type)
                // (as the gateway sends it)
                it.responseHeaders.add("Content-Encoding", "gzip")
                it.sendResponseHeaders(200, 0)
                val body = GZIPOutputStream(it.responseBody, true)
                body.write(first.toByteArray())
                body.flush()
                seen.await()
                body.write(rest.orEmpty().toByteArray())
                body.finish()
            }
        }
        server.start()
        try {
            val got = mutableListOf<String>()
            runBlocking {
                val api = OkHttpApi { "http://127.0.0.1:${server.address.port}" }
                got += api.getLines("/api/transit/v6/plan", emptyList()) { got += "first $it"; seen.countDown() }.body
            }
            return got
        } finally {
            seen.countDown()
            server.stop(0)
        }
    }

    @Test
    fun `the first line is there before the second`() =
        assertEquals(listOf("first {\"a\":1}", "{\"a\":2}\n"), read("application/jsonl", "{\"a\":1}\n", "{\"a\":2}\n"))

    @Test
    fun `an answer that isn't in lines is one, whatever is in it`() =
        assertEquals(listOf("{\n}\n"), read("application/json", "{\n}\n", null))

    @Test(expected = ApiException::class)
    fun `a first line that is cut off is none`() {
        read("application/jsonl", "{\"a\"", null)
    }
}
