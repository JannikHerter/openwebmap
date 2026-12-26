package org.openwebmap.app.map

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.core.shields.fillShieldTemplate
import org.openwebmap.app.core.shields.withLocalShields

/** Language placeholder in the exported styles (apps/web/scripts/export-native-style.ts). */
internal const val STYLE_LANG = "name:xx"

/**
 * Sources only the optional layers use: left out with them (nothing is fetched for them). Not
 * `owm-overlays`: the extra POIs (`pois_extra`) are always drawn from it.
 */
private val OPTIONAL_SOURCES = setOf("owm-dem", "owm-pt", "owm-shields", SRC_PISTES)

/** Ski pistes and lifts: a server or region from before them has none (web: ski/style.ts). */
internal const val SRC_PISTES = "owm-pistes"

/** A download preview must never fill in gaps from the network or another region. */
internal fun previewStyle(template: String, file: String, language: String): String {
    val style = Json.parseToJsonElement(template).jsonObject
    val layers = style.getValue("layers").jsonArray.filter {
        val source = it.jsonObject["source"]?.jsonPrimitive?.content
        source == null || source == "protomaps"
    }
    val local = JsonObject(mapOf("type" to JsonPrimitive("vector"), "url" to JsonPrimitive("pmtiles://file://$file")))
    val sprite = style.getValue("sprite").jsonPrimitive.content.substringAfterLast('/')
    return JsonObject(style + mapOf(
        "sprite" to JsonPrimitive("asset://offline/sprites/$sprite"),
        "sources" to JsonObject(mapOf("protomaps" to local)),
        "layers" to JsonArray(layers),
    )).toString().replace(STYLE_LANG, "name:$language")
}

/** Only these settings require a different base style. The other overlays are added at runtime. */
internal val MapLayers.styleSelection get() = copy(streetPhotos = false, contours = false, air = false)

/**
 * The last style assembled from app assets can serve another view (rotation, reopening
 * the map, connecting Android Auto). Keep just one string. Each map still fills in its
 * own server, language, offline file and current archive versions after this step.
 */
internal class StyleTemplates {
    private class Template(val name: String, val layers: MapLayers, val shields: List<String>?, val pistes: Boolean, val json: String)
    private var last: Template? = null

    /**
     * `shields`: the countries whose shields the style works out itself, null for the ones from tiles.
     * `pistes`: there are tiles of them.
     */
    @Synchronized
    fun get(name: String, layers: MapLayers, shields: List<String>?, pistes: Boolean = true, asset: (String) -> String): String {
        val selection = layers.styleSelection
        last?.let { if (it.name == name && it.layers == selection && it.shields == shields && it.pistes == pistes) return it.json }
        val json = styleWithLayers(asset(name), selection, shields?.let { fillShieldTemplate(asset("local-shields"), it) }, pistes)
        last = Template(name, selection, shields, pistes, json)
        return json
    }
}

/**
 * The exported style (all optional layers in, each tagged with its group, see the web app's
 * scripts/export-native-style.ts) with the groups that are off taken out, the POI filter of the
 * public transport map when that is on, and the aerial photos of the chosen year. With
 * `shields`, those draw the road numbers instead of the tiles of the shields (ShieldTemplate.kt).
 * `pistes`: there are tiles of the pistes and lifts.
 */
fun styleWithLayers(json: String, layers: MapLayers, shields: JsonArray? = null, pistes: Boolean = true): String {
    val groups = if (pistes) layers.styleGroups else layers.styleGroups - setOf("pistes", "lifts")
    val style = Json.parseToJsonElement(json).jsonObject
    val exported = style.getValue("layers").jsonArray
    val sourceLayers = if (shields == null) exported else withLocalShields(exported, shields)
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
