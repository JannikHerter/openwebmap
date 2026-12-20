package org.openwebmap.app.benchmarks

import java.util.Locale

// Consume every result, including warm-up. Never time the Kotlin build or initial fixture reads.
@Volatile private var sink: Any? = null

/**
 * Times each scenario (or those whose name starts with one of the arguments). `--json` adds one
 * line at the end with every median and sample, for CI's A/B job (scripts/ci/android-bench-ab.sh).
 */
fun main(args: Array<String>) {
    val json = "--json" in args
    val prefixes = args.filter { it != "--json" }
    val scenarios = mapScenarios() + routeScenarios() + searchScenarios()
    for (prefix in prefixes) require(scenarios.keys.any { it.startsWith(prefix) }) { "No benchmark for $prefix" }
    val results = mutableListOf<String>()
    for ((name, run) in scenarios) {
        if (prefixes.isNotEmpty() && prefixes.none { name.startsWith(it) }) continue
        // Batch fast operations too. Warm up for at least 2 s before taking 15 samples.
        fun batch(ms: Int): Double {
            val start = System.nanoTime()
            var elapsed: Long
            var count = 0
            do {
                sink = run()
                count++
                elapsed = System.nanoTime() - start
            } while (elapsed < ms * 1_000_000L)
            return elapsed / 1e6 / count
        }
        batch(2000)
        val times = List(15) { batch(200) }
        val median = times.sorted()[7]
        val samples = times.joinToString(",") { "%.5f".format(Locale.ROOT, it) }
        println("%-24s %9.4f ms  result=%s  samples=%s".format(Locale.ROOT, name, median, sink, samples))
        // the names are plain ASCII ids ("search.typing"): nothing to escape
        results += "{\"name\":\"$name\",\"medianMs\":${"%.6f".format(Locale.ROOT, median)},\"samplesMs\":[$samples]}"
    }
    if (json) println("{\"benchmarks\":[${results.joinToString(",")}]}")
}
