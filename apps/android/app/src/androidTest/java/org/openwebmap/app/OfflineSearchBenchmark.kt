package org.openwebmap.app

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.offline.search.OfflineGeocoder
import org.openwebmap.app.core.offline.search.OfflineSearch
import org.openwebmap.app.core.offline.search.RegionIndex
import org.openwebmap.app.data.OfflineSearchDb
import java.io.File

/**
 * How fast the phone searches a real region (ADR 0014): replays queries letter by letter, as
 * typed, through the phone's geocoder, and writes the times per keystroke (with and without the
 * typo try) and per reverse lookup. Not a test; runs only when asked for, on a region file and
 * queries pushed to the app's folder:
 *
 *     adb push data/offline-search/bw.sqlite /sdcard/Android/data/org.openwebmap.app.debug/files/bench/region.sqlite
 *     adb push data/offline-search/bw-queries.jsonl /sdcard/Android/data/org.openwebmap.app.debug/files/bench/queries.jsonl
 *     adb shell am instrument -w -e class org.openwebmap.app.OfflineSearchBenchmark -e owmSearchBench true \
 *       org.openwebmap.app.debug.test/androidx.test.runner.AndroidJUnitRunner
 *     adb pull /sdcard/Android/data/org.openwebmap.app.debug/files/bench/result.txt
 *
 * (installed with `adb install -r` of the app and its test APK: `connected-test.sh` would
 * uninstall the app afterwards, with its regions.)
 */
@RunWith(AndroidJUnit4::class)
class OfflineSearchBenchmark {
    private val wanted = InstrumentationRegistry.getArguments().getString("owmSearchBench") == "true"

    @Test
    fun replayQueriesLetterByLetter() {
        assumeTrue("asked for with owmSearchBench=true", wanted)
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.getExternalFilesDir(null), "bench")
        val out = StringBuilder()
        fun say(line: String) {
            Log.i("OwmSearchBench", line)
            out.appendLine(line)
        }
        val t0 = System.nanoTime()
        val db = OfflineSearchDb(File(dir, "region.sqlite"))
        val engine = OfflineSearch(RegionIndex(db))
        say("open: %.0f ms".format((System.nanoTime() - t0) / 1e6))
        var typo = false
        engine.trace = { typo = !it.contains("typo none") }
        val geocoder = OfflineGeocoder { listOf(engine) }

        val withoutTypo = ArrayList<Double>()
        val withTypo = ArrayList<Double>()
        val reverse = ArrayList<Double>()
        val slow = ArrayList<Pair<Double, String>>()
        val queries = File(dir, "queries.jsonl").readLines().filter { it.isNotBlank() }.map { Json.parseToJsonElement(it).jsonObject }
        for (query in queries) {
            val path = query["path"]!!.jsonPrimitive.content
            // (a parameter given more than once is a list: osm_tag)
            val params = query["params"]!!.jsonObject.flatMap { (k, v) ->
                ((v as? JsonArray) ?: JsonArray(listOf(v))).map { k to it.jsonPrimitive.content }
            }
            if (path == "/reverse") {
                val t = System.nanoTime()
                geocoder.answer(path, params)
                reverse += (System.nanoTime() - t) / 1e6
                continue
            }
            val q = params.firstOrNull { it.first == "q" }?.second ?: continue
            // every keystroke: the query as it stood after each letter
            var end = 0
            while (end < q.length) {
                end += Character.charCount(q.codePointAt(end))
                val typed = q.substring(0, end)
                if (typed.isBlank() || typed.endsWith(' ')) continue
                typo = false
                val t = System.nanoTime()
                val answer = geocoder.answer(path, params.map { if (it.first == "q") "q" to typed else it })
                val ms = (System.nanoTime() - t) / 1e6
                check(answer.status == 200) { "$typed: ${answer.body}" }
                (if (typo) withTypo else withoutTypo) += ms
                slow += ms to typed
            }
        }
        db.close()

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
        say("slowest: " + slow.sortedByDescending { it.first }.take(15).joinToString { "%s %.0f".format(it.second, it.first) })
        File(dir, "result.txt").writeText(out.toString())
    }
}
