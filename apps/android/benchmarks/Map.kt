package org.openwebmap.app.benchmarks

import kotlinx.coroutines.runBlocking
import org.openwebmap.app.core.contours.ContourTiles
import org.openwebmap.app.core.contours.DemTile
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.map.styleWithLayers
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** What the phone and Android Auto prepare for MapLibre. File reads and drawing are separate. */
fun mapScenarios(): Map<String, () -> Any> {
    fun asset(name: String) = checkNotNull(MapLayers::class.java.getResource("/style/$name.json")).readText()
    val light = asset("light")
    val dark = asset("dark")
    val satellite = asset("satellite")
    val plain = MapLayers()
    val trails = MapLayers(terrain = true, hiking = true, cycling = true)
    val stations = MapLayers(transit = true, indoor = true)
    val historical = MapLayers(imageryYear = 2018)

    // A repeatable 512 px hill landscape, continuous across tile edges. Supply decoded elevations
    // as if the terrain cache were warm, then build new contour tiles at two different zooms.
    val size = 512
    val dem = DemTile(size, size, FloatArray(size * size) { i ->
        val x = (i % size) * 2 * PI / size
        val y = (i / size) * 2 * PI / size
        (450 + 110 * cos(x) * sin(y) + 35 * sin(3 * x + 2 * y)).toFloat()
    })
    return linkedMapOf(
        "map.style" to {
            val style = styleWithLayers(light, plain)
            check("\"id\":\"pois\"" in style && "\"owm-pt\"" !in style)
            style.length
        },
        "map.layers" to {
            val walking = styleWithLayers(dark, trails)
            val transit = styleWithLayers(light, stations)
            val aerial = styleWithLayers(satellite, historical)
            check("owm-routes-hiking" in walking && "owm-pt-stops" in transit && "/history/2018/" in aerial)
            walking.length + transit.length + aerial.length
        },
        "map.contours" to {
            runBlocking {
                val tiles = ContourTiles({ _, _, _ -> dem })
                val overview = tiles.lines(13, 4254, 2742)
                val detail = tiles.lines(15, 17017, 10969)
                check(overview.isNotEmpty() && detail.isNotEmpty())
                overview.sumOf { it.xy.size / 2 } + detail.sumOf { it.xy.size / 2 }
            }
        },
    )
}
