package org.openwebmap.app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.ForecastMapHour
import org.openwebmap.app.core.api.ForecastMapAnswer
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import java.io.File
import java.time.Instant
import java.util.Base64

@Serializable
private class Number(val at: List<Double>, val value: Int, val from: Int? = null)

@Serializable
private class NumbersInView(val field: String, val view: List<Double>, val zoom: Double, val expected: List<Number>)

@Serializable
private class Value(val value: Int, val from: Int? = null)

@Serializable
private class ValueAt(val field: String, val at: List<Double>, val expected: Value?)

@Serializable
private class ForecastCases(
    val bounds: List<Double>, val temperature: String, val wind: String, val direction: String,
    val inView: List<NumbersInView>, val at: List<ValueAt>,
)

/** The web app's weather/forecastMap.test.ts, with the same cases (packages/shared). */
class ForecastMapTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val cases = json.decodeFromString<ForecastCases>(File("../../../packages/shared/src/fixtures/forecast-map.json").readText())

    private fun png(base64: String) = Base64.getDecoder().decode(base64)
    private fun box(b: List<Double>) = BBox(b[0], b[1], b[2], b[3])
    private fun hour(field: String): HourValues =
        if (field == "wind") HourValues(ForecastField.WIND, box(cases.bounds), readForecastValues(png(cases.wind))!!, readForecastValues(png(cases.direction)))
        else HourValues(ForecastField.TEMPERATURE, box(cases.bounds), readForecastValues(png(cases.temperature))!!)

    @Test
    fun `the pictures hold their values`() {
        val values = readForecastValues(png(cases.temperature))!!
        assertEquals(16 to 12, values.width to values.height)
        assertEquals(listOf(0, 91, 92, 127), listOf(values.at(0, 0), values.at(1, 0), values.at(2, 0), values.at(15, 11)))
    }

    @Test
    fun `another kind of file, or one that ends early, is refused`() {
        val whole = png(cases.wind)
        assertNotNull(readForecastValues(whole))
        assertNull(readForecastValues("<html>".repeat(20).toByteArray()))
        assertNull(readForecastValues(whole.copyOf().also { it[25] = 6 }))
        for (size in listOf(0, 20, 40, whole.size / 2, whole.size - 30)) assertNull("$size", readForecastValues(whole.copyOf(size)))
    }

    @Test
    fun `writes numbers on a view`() {
        fun rounded(v: Double) = Math.round(v * 1e5) / 1e5
        for (view in cases.inView) {
            val found = hour(view.field).valuesIn(box(view.view), view.zoom)
            assertEquals(
                "${view.field} at zoom ${view.zoom}",
                view.expected.map { Triple(rounded(it.at[0]), rounded(it.at[1]), ForecastValue(it.value, it.from)) }.toSet(),
                found.map { (at, value) -> Triple(rounded(at.lon), rounded(at.lat), value) }.toSet(),
            )
            assertEquals(view.expected.size, found.size)
        }
    }

    @Test
    fun `says the value at a place, or that there is none`() {
        for (c in cases.at) {
            assertEquals("${c.field} ${c.at}", c.expected?.let { ForecastValue(it.value, it.from) }, hour(c.field).valueAt(LngLat(c.at[0], c.at[1])))
        }
    }

    @Test
    fun `a short last row of wind directions leaves the four rows above it together`() {
        val wind = HourValues(
            ForecastField.WIND, BBox(0.0, 0.0, 4.0, 5.0),
            ForecastValues(4, 5, ByteArray(20) { 6 }),
            ForecastValues(1, 2, byteArrayOf(1, 10)),
        )
        assertEquals(ForecastValue(5, 0), wind.valueAt(LngLat(0.5, 1.5)))
        val column = wind.valuesIn(BBox(0.0, 0.0, 0.9, 5.0), zoom = 10.0)
        assertEquals(listOf(0, 0, 0, 0, 90), column.map { it.second.from })

        val missingLastRow = HourValues(wind.field, wind.bounds, wind.values, ForecastValues(1, 1, byteArrayOf(1)))
        assertEquals(ForecastValue(5), missingLastRow.valueAt(LngLat(0.5, 0.5)))
    }

    @Test
    fun `keeps the chosen hour when a newer run comes, and starts anew when it has passed`() {
        val hours = listOf("12", "15", "18").map { ForecastMapHour("b-$it", "2026-12-25T$it:00:00Z") }
        assertEquals("b-15", hourOf(hours, "2026-12-25T15:00:00Z")?.id)
        assertEquals("b-12", hourOf(hours, "2026-12-25T09:00:00Z")?.id)
        assertNull(hourOf(emptyList(), null))
    }

    @Test
    fun `reads the server's answer`() {
        val answer = json.decodeFromString<ForecastMapAnswer>(
            """{"run":"2026-12-25T06:00:00.000Z","hours":[{"id":"2026122506-006","time":"2026-12-25T12:00:00.000Z"}],
               "bounds":[-25,30,50,71.75],"colors":{"wind":[[0,"#ffffff"],[5.5,"#00ff00"],[9,"red"]]}}""",
        )
        assertEquals(BBox(-25.0, 30.0, 50.0, 71.75), answer.area)
        assertEquals(listOf(0f to "#ffffff", 5.5f to "#00ff00"), answer.scale("wind"))
        assertEquals(emptyList<Pair<Float, String>>(), answer.scale("temperature"))
        assertFalse(isOldRun(answer.run, Instant.parse("2026-12-25T16:00:00Z").toEpochMilli()))
        assertTrue(isOldRun(answer.run, Instant.parse("2026-12-25T21:00:00Z").toEpochMilli()))
    }
}
