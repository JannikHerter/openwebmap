package org.openwebmap.app.map

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.core.offline.CYCLEWAYS
import org.openwebmap.app.core.offline.PISTES
import org.openwebmap.app.core.offline.TRAILS
import org.openwebmap.app.core.shields.fillShieldTemplate
import java.io.File

/** The exported styles' optional layers, taken out or left in as the layers say. */
class StyleLayersTest {
    private fun asset(name: String) = File("src/main/assets/style/$name.json").readText()

    private fun shields(vararg countries: String) = fillShieldTemplate(asset("local-shields"), countries.toList())

    private fun ids(json: String) = Json.parseToJsonElement(json).jsonObject.getValue("layers").jsonArray.map { it.jsonObject.getValue("id").jsonPrimitive.content }
    private fun sources(json: String) = Json.parseToJsonElement(json).jsonObject.getValue("sources").jsonObject.keys

    @Test
    fun `a coverage preview uses only the chosen local map and bundled assets`() {
        for (name in listOf("light", "dark")) {
            val base = styleWithLayers(asset(name), MapLayers(), shields("de"))
            val preview = previewStyle(base, "/maps/area.pmtiles", "nl")
            assertEquals(setOf("protomaps"), sources(preview))
            assertTrue(preview.contains("pmtiles://file:///maps/area.pmtiles"))
            assertTrue(preview.contains("asset://offline/sprites/$name"))
            assertFalse(preview.contains("https://"))
            assertTrue("places_locality" in ids(preview))
            assertFalse("pois_extra" in ids(preview))
        }
    }

    @Test
    fun `a second map shares the template until the theme, style layers or shield source changes`() {
        val cache = StyleTemplates()
        val first = cache.get("light", MapLayers(), null, asset = ::asset)
        val overlays = MapLayers(contours = true, streetPhotos = true, air = true)
        assertSame(first, cache.get("light", overlays, null) { error("reread $it") })
        assertEquals(styleWithLayers(asset("dark"), overlays), cache.get("dark", overlays, null, asset = ::asset))
        val terrain = overlays.copy(terrain = true)
        val online = cache.get("dark", terrain, null, asset = ::asset)
        assertTrue("owm-dem" in sources(online))
        val local = cache.get("dark", terrain, listOf("de"), asset = ::asset)
        assertFalse("owm-shields" in sources(local))
        assertSame(local, cache.get("dark", terrain, listOf("de")) { error("reread $it") })
        // in another country
        assertTrue("roads_shields_fr" in ids(cache.get("dark", terrain, listOf("fr"), asset = ::asset)))
        assertEquals(online, cache.get("dark", terrain, null, asset = ::asset))
    }

    @Test
    fun `precomputed shields online and the same place in the layer order without their tiles`() {
        val local = shields("de", "at")
        val options = MapLayers(transit = true, cycling = true)
        for (name in listOf("light", "dark", "satellite", "satellite-dark")) {
            val online = styleWithLayers(asset(name), options)
            val offline = styleWithLayers(asset(name), options, local)
            val before = ids(online)
            val after = ids(offline)
            assertTrue("owm-shields" in sources(online))
            assertFalse("owm-shields" in sources(offline))
            assertTrue("roads_shields_1" in before && "roads_shields_de" !in before)
            assertTrue("roads_shields_1" !in after && "roads_shields_de" in after)
            assertEquals(1, after.count { it == "backdrop-roads_shields" })
            assertEquals(before.filterNot { "roads_shields" in it }, after.filterNot { "roads_shields" in it })
            // right above the world overview's, as the ones from tiles
            assertEquals(after.indexOf("backdrop-roads_shields") + 1, after.indexOf("roads_shields_de_3"))
            assertEquals(before.indexOf("backdrop-roads_shields") + 1, before.indexOf("roads_shields"))
            assertEquals("asset://offline/fonts/{fontstack}/{range}.pbf", Json.parseToJsonElement(online).jsonObject.getValue("glyphs").jsonPrimitive.content)
        }
    }

    @Test
    fun `without layers none of the optional ones nor their sources`() {
        val out = styleWithLayers(asset("light"), MapLayers())
        assertFalse(ids(out).any { it == "owm-hillshade" || it.startsWith("owm-indoor") || it.startsWith("owm-routes") || it.startsWith("owm-junctions") })
        assertFalse("owm-dem" in sources(out) || "owm-pt" in sources(out))
        assertFalse(ids(out).any { it.startsWith("owm-pt-") })
        assertTrue("protomaps" in sources(out))
        // the offices and healthcare places the basemap leaves out come from our overlays
        assertTrue("pois_extra" in ids(out) && "owm-overlays" in sources(out))
    }

    @Test
    fun `each layer where the web app puts it`() {
        val all = ids(asset("dark"))
        val out = ids(styleWithLayers(asset("dark"), MapLayers(terrain = true, hiking = true)))
        assertTrue("owm-hillshade" in out && "owm-routes-hiking" in out && "owm-junctions-hiking" in out)
        assertFalse("owm-routes-cycling" in out)
        // the order is the exported one
        assertEquals(all.filter { it in out }, out)
        assertTrue("owm-dem" in sources(styleWithLayers(asset("dark"), MapLayers(terrain = true))))
    }

    @Test
    fun `pistes with all lifts, the hiking map with those for walkers, neither without their tiles`() {
        for (name in listOf("light", "dark", "satellite", "satellite-dark")) {
            fun skiing(layers: MapLayers, vararg missing: String) =
                styleWithLayers(asset(name), layers, missing = missing.toSet()).let { json -> ids(json).filter { it.startsWith("owm-pistes") || it.startsWith("owm-lifts") } to (themeSource(PISTES) in sources(json)) }
            val (all, source) = skiing(MapLayers(pistes = true))
            assertTrue(source && listOf("owm-pistes-downhill", "owm-pistes-tour", "owm-pistes-drag-lifts", "owm-lifts").all { it in all })
            assertEquals(listOf("owm-lifts", "owm-lifts-ticks", "owm-lifts-labels") to true, skiing(MapLayers(hiking = true)))
            assertEquals(emptyList<String>() to false, skiing(MapLayers(cycling = true)))
            assertEquals(emptyList<String>() to false, skiing(MapLayers(pistes = true, hiking = true), PISTES))
        }
        val cache = StyleTemplates()
        val with = cache.get("light", MapLayers(pistes = true), null, asset = ::asset)
        assertTrue(cache.get("light", MapLayers(pistes = true), null, setOf(PISTES), asset = ::asset) != with)
    }

    @Test
    fun `the hiking map has the paths under its routes and the huts among the places`() {
        for (name in listOf("light", "dark", "satellite", "satellite-dark")) {
            fun style(layers: MapLayers, vararg missing: String) = ids(styleWithLayers(asset(name), layers, missing = missing.toSet()))
            fun List<String>.trails() = filter { it.startsWith("owm-trails") }
            val all = style(MapLayers(hiking = true))
            assertTrue(all.indexOf("owm-trails-alpine") in 0 until all.indexOf("owm-routes-hiking"))
            assertEquals(listOf("pois", "owm-trails-places", "owm-trails-huts"), all.subList(all.indexOf("pois"), all.indexOf("pois") + 3))
            assertEquals(all.trails(), style(MapLayers(hiking = true).offline()).trails())
            assertEquals(emptyList<String>(), style(MapLayers(hiking = true), TRAILS).trails())
            assertEquals(emptyList<String>(), style(MapLayers(cycling = true)).trails())
        }
    }

    @Test
    fun `the cycling map has the tracks and lanes under its routes, and only the routes without their tiles`() {
        for (name in listOf("light", "dark", "satellite", "satellite-dark")) {
            fun style(layers: MapLayers, vararg missing: String) = styleWithLayers(asset(name), layers, missing = missing.toSet())
            fun ways(json: String) = ids(json).filter { it.startsWith("owm-cycleways") }
            val all = style(MapLayers(cycling = true))
            assertTrue(themeSource(CYCLEWAYS) in sources(all) && listOf("owm-cycleways-track", "owm-cycleways-lane-side", "owm-cycleways-none").all { it in ways(all) })
            assertTrue(ids(all).indexOf("owm-cycleways-none") < ids(all).indexOf("owm-routes-cycling"))
            // offline: the region has them, not the routes
            assertEquals(ways(all), ways(style(MapLayers(cycling = true).offline())))
            for (without in listOf(style(MapLayers(cycling = true), CYCLEWAYS), style(MapLayers(hiking = true)))) {
                assertEquals(emptyList<String>() to false, ways(without) to (themeSource(CYCLEWAYS) in sources(without)))
            }
            assertTrue("owm-routes-cycling" in ids(style(MapLayers(cycling = true), CYCLEWAYS)))
        }
    }

    @Test
    fun `aerial photos of the chosen year`() {
        val out = styleWithLayers(asset("satellite"), MapLayers(imageryYear = 2018))
        assertTrue(out.contains("/api/places/v1/imagery/history/2018/{z}/{x}/{y}"))
        assertFalse(styleWithLayers(asset("satellite"), MapLayers()).contains("/history/"))
    }

    private fun poiFilter(json: String, layer: String = "pois") = Json.parseToJsonElement(json).jsonObject.getValue("layers").jsonArray
        .first { it.jsonObject.getValue("id").jsonPrimitive.content == layer }.jsonObject["filter"].toString()

    @Test
    fun `public transport with its layers and source, and only transit POIs below zoom 17`() {
        val plain = styleWithLayers(asset("light"), MapLayers())
        val out = styleWithLayers(asset("light"), MapLayers(transit = true))
        assertTrue("owm-pt" in sources(out))
        assertTrue(listOf("owm-pt-dim", "owm-pt-urban", "owm-pt-urban-labels", "owm-pt-stop-labels").all { it in ids(out) })
        val below17 = """[">=",["zoom"],17]"""
        assertFalse(poiFilter(plain).contains(below17))
        assertTrue(poiFilter(out).contains(poiFilter(plain)) && poiFilter(out).contains(below17))
        assertTrue(poiFilter(out, "pois_extra").contains(below17))
    }
}
