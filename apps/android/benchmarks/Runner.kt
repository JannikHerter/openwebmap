package org.openwebmap.app.benchmarks

import java.util.Locale

// Consume every result, including warm-up. Never time the Kotlin build or initial fixture reads.
@Volatile private var sink: Any? = null

fun main(args: Array<String>) {
    val scenarios = mapScenarios() + routeScenarios() + searchScenarios()
    for (prefix in args) require(scenarios.keys.any { it.startsWith(prefix) }) { "No benchmark for $prefix" }
    for ((name, run) in scenarios) {
        if (args.isNotEmpty() && args.none { name.startsWith(it) }) continue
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
        val samples = times.joinToString(",") { "%.5f".format(Locale.ROOT, it) }
        println("%-24s %9.4f ms  result=%s  samples=%s".format(Locale.ROOT, name, times.sorted()[7], sink, samples))
    }
}
