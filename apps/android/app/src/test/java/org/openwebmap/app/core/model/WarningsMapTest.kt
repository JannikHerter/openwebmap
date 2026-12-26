package org.openwebmap.app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.api.WarningsMapAnswer
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

@Serializable
private class Look(
    val name: String,
    val bounds: List<Double>,
    val span: String,
    val state: String?,
    val known: Boolean = true,
    val gaps: List<String>,
    val coast: List<String> = emptyList(),
)

@Serializable
private class Tap(val at: List<Double>, val span: String, val warnings: List<String>, val gap: String?)

@Serializable
private class Cases(val answer: WarningsMapAnswer, val spans: Map<String, List<String>>, val views: List<Look>, val taps: List<Tap>)

/** The web app's weather/warningsMap.test.ts, with the same cases (packages/shared). */
class WarningsMapTest {
    private val cases = Json { ignoreUnknownKeys = true }
        .decodeFromString<Cases>(File("../../../packages/shared/src/fixtures/warnings-map.json").readText())
    private val data = readWarnings(cases.answer)

    private fun span(name: String) =
        cases.spans.getValue(name).map { Instant.parse(it).toEpochMilli() }.let { (from, to) -> WarningSpan(from, to) }

    @Test
    fun `says what a view shows`() {
        val states = mapOf(null to null, "empty" to LayerState.Empty, "notHere" to LayerState.NotHere)
        for (v in cases.views) {
            val (w, s, e, n) = v.bounds
            val seen = data.lookAt(BBox(w, s, e, n), LngLat((w + e) / 2, (s + n) / 2), span(v.span)) { v.known }
            assertEquals(v.name, WarningsLook(states.getValue(v.state), v.gaps, v.coast), seen)
        }
    }

    @Test
    fun `finds the warnings at a point, the most severe first`() {
        for (tap in cases.taps) {
            val found = data.at(LngLat(tap.at[0], tap.at[1]), span(tap.span))
            assertEquals("${tap.at}, ${tap.span}", tap.warnings to tap.gap, found.warnings.map { it.id } to found.gap?.country)
        }
    }

    @Test
    fun `is too old after ten minutes, ours or what the server had of MeteoAlarm`() {
        val now = Instant.parse("2026-12-25T12:00:00Z")
        fun ago(min: Long) = now.minusSeconds(60 * min)
        fun since(checked: Map<String, String>, at: Long) = oldSince(checked, ago(at).toEpochMilli(), now.toEpochMilli())
        assertNull(since(emptyMap(), 9))
        assertEquals(ago(11).toEpochMilli(), since(emptyMap(), 11))
        assertNull(since(mapOf("meteoalarm" to "${ago(9)}"), 0))
        assertEquals(ago(11).toEpochMilli(), since(mapOf("meteoalarm" to "${ago(11)}"), 2))
        // the others are asked less often
        assertNull(since(mapOf("knmi" to "${ago(30)}"), 0))
    }

    @Test
    fun `offers now, the rest of today and the next two days`() {
        val zone = ZoneId.of("Europe/Berlin")
        fun midnight(day: Int) = LocalDate.of(2026, 12, day).atStartOfDay(zone).toInstant().toEpochMilli()
        val now = midnight(25) + 12 * 3_600_000
        assertEquals(
            listOf(
                WarningSpan(now, now + 1), WarningSpan(now, midnight(26)),
                WarningSpan(midnight(26), midnight(27)), WarningSpan(midnight(27), midnight(28)),
            ),
            warningSpansAt(now, zone),
        )
    }

    @Test
    fun `keeps the order they are drawn in, and leaves out one whose area the answer lacks`() {
        assertEquals(listOf(0, 0, 2), data.warnings.map { it.level })
        assertEquals(2, data.warnings[0].area.polygons.single().size)
        assertEquals(0, readWarnings(cases.answer.copy(shapes = emptyList())).warnings.size)
    }
}
