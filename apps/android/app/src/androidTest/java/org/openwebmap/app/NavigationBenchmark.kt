package org.openwebmap.app

import androidx.test.platform.app.InstrumentationRegistry

/** One round of actual client work with the same inputs on every run. */
internal suspend fun navigationBench(c: AppContainer, report: (String, Double) -> Unit) {
    val assets = InstrumentationRegistry.getInstrumentation().context.assets
    val replay = RouteReplay(c.strings) { assets.open("fixtures/$it").bufferedReader().use { file -> file.readText() } }
    val drive = replay.prepareDrive()
    val listed = replay.first()
    var start = System.nanoTime()
    replay.alternatives(listed)
    report("routing.alternatives", (System.nanoTime() - start) / 1e6)
    start = System.nanoTime()
    drive()
    report("navigation.fixes", (System.nanoTime() - start) / 1e6)
    start = System.nanoTime()
    replay.traffic()
    report("navigation.traffic", (System.nanoTime() - start) / 1e6)
}
