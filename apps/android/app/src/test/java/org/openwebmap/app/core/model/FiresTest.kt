package org.openwebmap.app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.api.FiresAnswer
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import java.io.File
import java.time.Instant

@Serializable
private class FiresView(val name: String, val bounds: List<Double>, val hours: Int, val look: String?)

@Serializable
private class FiresTap(val name: String, val at: List<Double>, val zoom: Double, val hours: Int, val spot: String?, val usual: Boolean?, val burnt: String?)

@Serializable
private class FiresCases(val now: String, val answer: FiresAnswer, val views: List<FiresView>, val taps: List<FiresTap>)

/** The web app's fires/fires.test.ts, with the same cases (packages/shared). */
class FiresTest {
    private val cases = Json { ignoreUnknownKeys = true }
        .decodeFromString<FiresCases>(File("../../../packages/shared/src/fixtures/fires.json").readText())
    private val data = readFires(cases.answer)

    private fun after(hours: Int) = Instant.parse(cases.now).toEpochMilli() + hours * 3_600_000L

    @Test
    fun `says what a view shows`() {
        val looks = mapOf(null to null, "unknown" to FiresLook.UNKNOWN, "notHere" to FiresLook.NOT_HERE, "old" to FiresLook.OLD, "none" to FiresLook.NONE)
        for (v in cases.views) {
            val (w, s, e, n) = v.bounds
            assertEquals(v.name, looks.getValue(v.look), data.lookAt(BBox(w, s, e, n), LngLat((w + e) / 2, (s + n) / 2), after(v.hours)))
        }
    }

    @Test
    fun `finds what is at a tap`() {
        for (tap in cases.taps) {
            val found = data.at(LngLat(tap.at[0], tap.at[1]), tap.zoom, after(tap.hours))
            assertEquals(tap.name, tap.spot?.let { Instant.parse(it).toEpochMilli() }, found?.spot?.at)
            assertEquals(tap.name, tap.usual, found?.spot?.usual)
            assertEquals(tap.name, tap.burnt, found?.burnt?.id)
        }
    }

    @Test
    fun `draws the newest last, fades what was seen before the last hours, and forgets it after a day`() {
        fun kinds(hours: Int) = data.spotsAt(after(hours)).map { it.kind(after(hours)) }
        assertEquals(listOf("older", "older", "new", "new", "usual", "usual"), kinds(0))
        assertEquals(listOf("older", "new", "new", "usual", "usual"), kinds(1))
        assertEquals(listOf("older", "older", "older", "usual", "usual"), kinds(6))
        assertEquals(emptyList<String>(), kinds(16))
    }

    @Test
    fun `knows nothing before the server has an image`() {
        val empty = readFires(FiresAnswer(listOf(-24.0, 34.0, 34.0, 71.0), emptyList(), emptyList()))
        assertEquals(FiresLook.UNKNOWN, empty.lookAt(BBox(9.0, 39.0, 11.0, 41.0), LngLat(10.0, 40.0), after(0)))
    }
}
