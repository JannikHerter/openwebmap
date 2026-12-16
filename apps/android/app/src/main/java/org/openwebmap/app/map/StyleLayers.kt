package org.openwebmap.app.map

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.openwebmap.app.core.model.MapLayers

/**
 * Sources only the optional layers use: left out with them (nothing is fetched for them). Not
 * `owm-overlays`: the extra POIs (`pois_extra`) are always drawn from it.
 */
private val OPTIONAL_SOURCES = setOf("owm-dem", "owm-pt", "owm-shields")

/** A download, or a server without shields.pmtiles, reads the same shields from its roads. */
private fun localShields(layers: JsonArray, expressions: String): JsonArray {
    val local = Json.parseToJsonElement(expressions).jsonArray
    val result = layers.toMutableList()
    val first = result.indexOfFirst { it.jsonObject["source"]?.jsonPrimitive?.content == "owm-shields" }
    check(first >= 0)
    result.removeAll {
        it.jsonObject["source"]?.jsonPrimitive?.content == "owm-shields" ||
            it.jsonObject["id"]?.jsonPrimitive?.content == "backdrop-roads_shields"
    }
    result.addAll(first, local)
    return JsonArray(result)
}

/**
 * The exported style (all optional layers in, each tagged with its group, see the web app's
 * scripts/export-native-style.ts) with the groups that are off taken out, the POI filter of the
 * public transport map when that is on, and the aerial photos of the chosen year.
 */
fun styleWithLayers(json: String, layers: MapLayers, shieldExpressions: String? = null): String {
    val groups = layers.styleGroups
    val style = Json.parseToJsonElement(json).jsonObject
    val exported = style.getValue("layers").jsonArray
    val sourceLayers = if (shieldExpressions == null) exported else localShields(exported, shieldExpressions)
    val kept = sourceLayers.mapNotNull { layer ->
        val metadata = layer.jsonObject["metadata"] as? JsonObject
        val group = metadata?.get("owm:layer")?.jsonPrimitive?.contentOrNull
        val transitFilter = metadata?.get("owm:transit-filter")
        when {
            group != null && group !in groups -> null
            transitFilter != null && layers.transit -> JsonObject(layer.jsonObject + ("filter" to transitFilter))
            else -> layer
        }
    }
    val used = kept.mapNotNull { it.jsonObject["source"]?.jsonPrimitive?.contentOrNull }.toSet()
    val sources = style.getValue("sources").jsonObject.filterKeys { it !in OPTIONAL_SOURCES || it in used }
    var out = JsonObject(style + mapOf("layers" to JsonArray(kept), "sources" to JsonObject(sources))).toString()
    if (layers.imageryYear != 0) out = out.replace("/api/places/v1/imagery/{z}/", "/api/places/v1/imagery/history/${layers.imageryYear}/{z}/")
    return out
}
