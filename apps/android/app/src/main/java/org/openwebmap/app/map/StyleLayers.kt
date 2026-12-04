package org.openwebmap.app.map

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.openwebmap.app.core.model.MapLayers

/** Sources only the optional layers use: left out with them (nothing is fetched for them). */
private val OPTIONAL_SOURCES = setOf("owm-dem", "owm-overlays")

/**
 * The exported style (all optional layers in, each tagged with its group, see the web app's
 * scripts/export-native-style.ts) with the groups that are off taken out, and the aerial photos
 * of the chosen year.
 */
fun styleWithLayers(json: String, layers: MapLayers): String {
    val groups = layers.styleGroups
    val style = Json.parseToJsonElement(json).jsonObject
    val kept = style.getValue("layers").jsonArray.filter { layer ->
        val group = (layer.jsonObject["metadata"] as? JsonObject)?.get("owm:layer")?.jsonPrimitive?.contentOrNull
        group == null || group in groups
    }
    val used = kept.mapNotNull { it.jsonObject["source"]?.jsonPrimitive?.contentOrNull }.toSet()
    val sources = style.getValue("sources").jsonObject.filterKeys { it !in OPTIONAL_SOURCES || it in used }
    var out = JsonObject(style + mapOf("layers" to JsonArray(kept), "sources" to JsonObject(sources))).toString()
    if (layers.imageryYear != 0) out = out.replace("/api/places/v1/imagery/{z}/", "/api/places/v1/imagery/history/${layers.imageryYear}/{z}/")
    return out
}
