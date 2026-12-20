package org.openwebmap.app

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.Geocoder
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.offline.SearchEngine
import org.openwebmap.app.core.offline.SearchHttp
import org.openwebmap.app.core.offline.search.OfflineGeocoder
import org.openwebmap.app.core.offline.search.OfflineSearch
import org.openwebmap.app.core.offline.search.RegionIndex
import org.openwebmap.app.core.timeline.PhoneOnly
import org.openwebmap.app.data.OfflineSearchDb
import java.io.File
import java.security.MessageDigest

/** A fresh Tübingen index each round. The batch includes the first lookup, prefixes, a typo, an address and a pin. */
internal suspend fun offlineSearchBench(report: (String, Double) -> Unit) {
    val (opening, searches) = withContext(Dispatchers.Default) {
        val test = InstrumentationRegistry.getInstrumentation()
        val file = File.createTempFile("tuebingen-", ".sqlite", test.targetContext.cacheDir)
        try {
            test.context.assets.open("fixtures/offline/tuebingen-mitte.search.sqlite").use { input ->
                file.outputStream().use { input.copyTo(it) }
            }
            val start = System.nanoTime()
            OfflineSearchDb(file).use { db ->
                val region = OfflineSearch(RegionIndex(db))
                val opening = (System.nanoTime() - start) / 1e6
                val engine = OfflineGeocoder { listOf(region) }
                val http = SearchHttp(PhoneOnly, SearchEngine(engine::answer), hasIndex = { true }, offlineFirst = { true })
                val search = Geocoder(http, http::answersOnPhone, PhoneOnly) { "de" }
                val market = LngLat(9.0536, 48.5203)
                val queries = listOf("St", "Stif", "Stiftsk", "Stiftskirche", "Stifskirche", "Mü", "Münz", "Münzgasse 32")
                val begin = System.nanoTime()
                val results = queries.map { search.find(it, market, zoom = 12.0) }
                val pin = search.reverse(LngLat(9.0560, 48.5201))
                val elapsed = (System.nanoTime() - begin) / 1e6
                check(results.all { it.fromPhone && it.places.isNotEmpty() } && pin != null)
                check(results.slice(2..4).all { it.places.first().id == "W29274390" })
                check(results.last().places.first().addr?.housenumber == "32")
                opening to elapsed
            }
        } finally {
            file.delete()
        }
    }
    report("loading.index", opening)
    report("search.offline", searches)
}

/**
 * How fast the phone searches a real region (ADR 0014): replays queries letter by letter, as
 * typed, through the phone's geocoder, and writes the times per keystroke (with and without the
 * typo try) and per reverse lookup. Compare the response hashes as well as the times for the
 * same input. Runs only when asked for, on region files and
 * queries pushed to the app's folder (every `region*.sqlite` there, searched together as with
 * that many regions downloaded):
 *
 *     app=org.openwebmap.app.debug
 *     adb -s "$serial" shell run-as "$app" mkdir -p files/bench
 *     adb -s "$serial" shell -T "run-as $app sh -c 'cat >files/bench/region.sqlite'" < data/offline-search/bw.sqlite
 *     adb -s "$serial" shell -T "run-as $app sh -c 'cat >files/bench/queries.jsonl'" < data/offline-search/bw-queries.jsonl
 *     adb -s "$serial" shell am instrument -w -e class org.openwebmap.app.OfflineSearchBenchmark \
 *       -e owmSearchBench private "$app.test/androidx.test.runner.AndroidJUnitRunner"
 *     adb -s "$serial" exec-out run-as "$app" cat files/bench/result.txt
 *
 * (installed with `adb -s "$serial" install -r` of the app and its test APK: `connected-test.sh` would
 * uninstall the app afterwards, with its regions.)
 */
@RunWith(AndroidJUnit4::class)
class OfflineSearchBenchmark {
    private val input = InstrumentationRegistry.getArguments().getString("owmSearchBench")

    @Test
    fun replayQueriesLetterByLetter() {
        assumeTrue("needs owmSearchBench=private or true", input == "private" || input == "true")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        // Android can deny adb access to Android/data before the first launch.
        // Keep the original external directory for existing benchmark scripts.
        val dir = File(if (input == "private") context.filesDir else context.getExternalFilesDir(null), "bench")
        val out = StringBuilder()
        fun say(line: String) {
            Log.i("OwmSearchBench", line)
            out.appendLine(line)
        }
        val files = dir.listFiles { f -> f.name.startsWith("region") && f.name.endsWith(".sqlite") }!!.sortedBy { it.name }
        val dbs = files.map { OfflineSearchDb(it) }
        val engines = dbs.map { db ->
            val t0 = System.nanoTime()
            OfflineSearch(RegionIndex(db)).also { say("open: %.0f ms".format((System.nanoTime() - t0) / 1e6)) }
        }
        say("regions: " + files.joinToString { it.name })
        // (set on the threads that search the other regions)
        val typoFlag = java.util.concurrent.atomic.AtomicBoolean()
        engines.forEach { e -> e.trace = { if (!it.contains("typo none")) typoFlag.set(true) } }
        val geocoder = OfflineGeocoder { engines }

        val withoutTypo = ArrayList<Double>()
        val withTypo = ArrayList<Double>()
        val reverse = ArrayList<Double>()
        val slow = ArrayList<Pair<Double, String>>()
        // Check the whole ordered result set, including every prefix. Keep hashing outside
        // the timers and don't retain the bodies of thousands of answers.
        val answers = MessageDigest.getInstance("SHA-256")
        fun record(body: String) {
            answers.update(body.toByteArray())
            answers.update('\n'.code.toByte())
        }
        val queries = File(dir, "queries.jsonl").readLines().filter { it.isNotBlank() }.map { Json.parseToJsonElement(it).jsonObject }
        for (query in queries) {
            val path = query["path"]!!.jsonPrimitive.content
            // (a parameter given more than once is a list: osm_tag)
            val params = query["params"]!!.jsonObject.flatMap { (k, v) ->
                ((v as? JsonArray) ?: JsonArray(listOf(v))).map { k to it.jsonPrimitive.content }
            }
            if (path == "/reverse") {
                val t = System.nanoTime()
                val answer = geocoder.answer(path, params)
                reverse += (System.nanoTime() - t) / 1e6
                check(answer.status == 200) { "reverse: ${answer.body}" }
                record(answer.body)
                continue
            }
            val q = params.firstOrNull { it.first == "q" }?.second ?: continue
            // every keystroke: the query as it stood after each letter
            var end = 0
            while (end < q.length) {
                end += Character.charCount(q.codePointAt(end))
                val typed = q.substring(0, end)
                if (typed.isBlank() || typed.endsWith(' ')) continue
                typoFlag.set(false)
                val t = System.nanoTime()
                val answer = geocoder.answer(path, params.map { if (it.first == "q") "q" to typed else it })
                val ms = (System.nanoTime() - t) / 1e6
                check(answer.status == 200) { "$typed: ${answer.body}" }
                record(answer.body)
                (if (typoFlag.get()) withTypo else withoutTypo) += ms
                slow += ms to typed
            }
        }
        dbs.forEach { it.close() }

        fun stats(name: String, v: List<Double>) {
            if (v.isEmpty()) return say("$name: none")
            val s = v.sorted()
            fun p(x: Double) = s[((s.size - 1) * x).toInt()]
            say("$name: n=${s.size} p50 %.1f ms, p95 %.1f ms, p99 %.1f ms, max %.1f ms".format(p(0.5), p(0.95), p(0.99), s.last()))
        }
        stats("keystrokes without the typo try", withoutTypo)
        stats("keystrokes with the typo try", withTypo)
        stats("all keystrokes", withoutTypo + withTypo)
        stats("reverse", reverse)
        say("responses SHA-256: " + answers.digest().joinToString("") { "%02x".format(it) })
        say("slowest: " + slow.sortedByDescending { it.first }.take(15).joinToString { "%s %.0f".format(it.second, it.first) })
        File(dir, "result.txt").writeText(out.toString())
    }
}
