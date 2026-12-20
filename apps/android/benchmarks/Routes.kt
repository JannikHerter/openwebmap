package org.openwebmap.app.benchmarks

import kotlinx.coroutines.runBlocking
import org.openwebmap.app.RouteReplay
import org.openwebmap.app.testing.EnglishStrings
import org.openwebmap.app.testing.fixture

fun routeScenarios(): Map<String, () -> Any> {
    val replay = RouteReplay(EnglishStrings(), ::fixture)
    val drive = runBlocking { replay.prepareDrive() }
    return linkedMapOf(
        "routing.alternatives" to { runBlocking { replay.alternatives(replay.first()) } },
        "navigation.drive" to drive,
        "navigation.traffic" to replay::traffic,
    )
}
