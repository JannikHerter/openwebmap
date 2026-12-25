package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.floatOrNull
import org.openwebmap.app.core.geo.BBox

/** An hour of the forecast; `id` names its pictures. */
@Serializable
data class ForecastMapHour(val id: String, val time: String)

/** The hours of wind and temperature that are ahead (packages/shared `WeatherMapResponse`). */
@Serializable
data class ForecastMapAnswer(
    /** When the model started: how old the forecast is. */
    val run: String,
    val hours: List<ForecastMapHour>,
    private val bounds: List<Double>,
    /** By field: `[value, "#rrggbb"]`, the pictures' colours at some values. */
    private val colors: Map<String, List<List<JsonPrimitive>>> = emptyMap(),
) {
    val area: BBox? get() = bounds.takeIf { it.size == 4 }?.let { (w, s, e, n) -> BBox(w, s, e, n) }

    fun scale(field: String): List<Pair<Float, String>> = colors[field].orEmpty().mapNotNull { step ->
        val value = step.getOrNull(0)?.floatOrNull ?: return@mapNotNull null
        step.getOrNull(1)?.content?.takeIf { HEX.matches(it) }?.let { value to it }
    }
}

private val HEX = Regex("#[0-9a-fA-F]{6}")
