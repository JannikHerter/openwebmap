package org.openwebmap.app.core.offline.search

import com.sun.net.httpserver.HttpServer
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.data.OfflineSearchDb
import org.robolectric.RobolectricTestRunner
import java.io.File
import java.net.InetSocketAddress
import java.net.URLDecoder
import java.util.Properties
import java.util.concurrent.Executors

/**
 * Not a test: serves the phone's search over a region file the way the geocoder serves its own
 * (Photon's /api and /reverse), so that apps/geocoder/eval/run.ts can compare the two. Runs only
 * when asked for (OWM_EVAL_SERVER=1) and data/offline-search/eval-server.properties names the file:
 *
 *     index=data/offline-search/bw.sqlite
 *     port=2401
 *     minutes=60
 *
 *     OWM_EVAL_SERVER=1 ./gradlew :app:testDebugUnitTest --tests '*OfflineEvalServer*' --rerun
 *
 * It stops after `minutes` or when data/offline-search/eval-server.stop appears.
 */
@RunWith(RobolectricTestRunner::class)
class OfflineEvalServer {
    private val repo = File("../../..").canonicalFile

    @Test
    fun serve() {
        val config = File(repo, "data/offline-search/eval-server.properties")
        assumeTrue(System.getenv("OWM_EVAL_SERVER") == "1" && config.isFile)
        val props = Properties().apply { config.reader().use(::load) }
        val stop = File(repo, "data/offline-search/eval-server.stop").apply { delete() }
        val files = props.getProperty("index").split(',').map { File(repo, it.trim()) }
        val engines = files.map { OfflineSearch(RegionIndex(OfflineSearchDb(it))) }
        val log = java.io.PrintWriter(java.io.FileWriter(File(repo, "data/offline-search/eval-server.out"), true), true)
        val traced = ThreadLocal<String>()
        for (e in engines) e.trace = { traced.set(it) }
        val geocoder = OfflineGeocoder { engines }
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", props.getProperty("port", "2401").toInt()), 64)
        server.createContext("/") { ex ->
            val query = (ex.requestURI.rawQuery ?: "").split('&').filter { it.isNotEmpty() }.map {
                val k = it.substringBefore('=')
                val v = it.substringAfter('=', "")
                URLDecoder.decode(k, "UTF-8") to URLDecoder.decode(v, "UTF-8")
            }
            val t0 = System.nanoTime()
            val answer = runCatching { geocoder.answer(ex.requestURI.path, query) }
                .getOrElse { GeocoderAnswer(500, """{"message":"${it.javaClass.simpleName}: ${it.message?.replace("\"", "'")}"}""") }
            val ms = (System.nanoTime() - t0) / 1e6
            if (answer.status == 500 || ms > 30) log.println("eval-server ${"%.0f".format(ms)} ms ${answer.status} ${traced.get() ?: ex.requestURI}")
            traced.remove()
            val body = answer.body.toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json; charset=utf-8")
            ex.sendResponseHeaders(answer.status, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.executor = Executors.newFixedThreadPool(4)
        server.start()
        log.println("eval-server: listening on ${server.address}")
        val until = System.currentTimeMillis() + props.getProperty("minutes", "60").toLong() * 60_000
        while (System.currentTimeMillis() < until && !stop.exists()) Thread.sleep(500)
        server.stop(0)
    }
}
