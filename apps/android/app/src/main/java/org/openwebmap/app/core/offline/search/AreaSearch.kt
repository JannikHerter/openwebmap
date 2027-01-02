package org.openwebmap.app.core.offline.search

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.PhotonFeature
import org.openwebmap.app.core.api.PhotonGeometry
import org.openwebmap.app.core.api.PhotonProperties
import org.openwebmap.app.core.api.PhotonResponse
import org.openwebmap.app.core.api.lenientJson
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.PmTilesReader
import org.openwebmap.app.core.geo.TileCache
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.offline.AREAS_KEPT
import org.openwebmap.app.core.offline.CELL_COLS
import org.openwebmap.app.core.offline.CELL_DEG
import org.openwebmap.app.core.offline.OfflineRegion
import java.io.File
import java.io.RandomAccessFile

/**
 * Name lookup in a route's existing map. The small town layer locates a town named in the
 * query, even away from the map centre. Only read detailed tiles around those two points.
 * The caches hold labels, never open files. Only installed builds can be searched.
 */
class AreaSearch(
    private val areas: () -> List<OfflineRegion>,
    private val mapFile: (OfflineRegion) -> File,
) {
    private val towns = TileCache<String, List<MapLabel>>(AREAS_KEPT)
    private val nearby = TileCache<Triple<String, Int, Int>, List<MapLabel>>(100)

    fun available() = areas().isNotEmpty()

    internal suspend fun supplement(query: List<Pair<String, String>>, regional: HttpResponse): HttpResponse {
        val params = query.toMap()
        val words = wordsFolded(fold(params["q"].orEmpty()), joined = false)
        if (words.isEmpty() || regional.status == 400) return regional
        val limit = params["limit"]?.toIntOrNull()?.coerceIn(1, 50) ?: 15
        val lon = params["lon"]?.toDoubleOrNull()
        val lat = params["lat"]?.toDoubleOrNull()
        val near = if (lon != null && lat != null) LngLat(lon, lat) else null
        val hits = ArrayList<MapLabel>()
        for (area in areas()) {
            try {
                RandomAccessFile(mapFile(area), "r").use { file ->
                    val map = PmTilesReader { offset, length ->
                        require(length in 1..4_194_304)
                        file.seek(offset)
                        ByteArray(length).also { file.readFully(it) }
                    }
                    hits += find(area, map, words, near)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Deleted or unreadable map. The other downloads still answer.
            }
        }
        if (hits.isEmpty()) return regional
        val found = if (regional.ok) lenientJson.decodeFromString<PhotonResponse>(regional.body) else null
        val indexed = found?.features.orEmpty()
        val labels = hits.sortedWith(
            compareByDescending<MapLabel> { it.words == words }
                // A station before a hotel whose longer name includes the station.
                .thenBy { label -> label.words.count { it !in words } }
                .thenBy { it.kind in STOP_PARTS }
                .thenByDescending { it.kind == "pedestrian" }
                .thenBy { it.distance(near) },
        ).distinctBy { it.localWords }.filterNot { hit ->
            indexed.any { f ->
                val (x, y) = f.geometry.coordinates
                (hit.name.equals(f.properties.name, ignoreCase = true) ||
                    hit.name.equals(f.properties.local_name, ignoreCase = true)) && hit.distance(LngLat(x, y)) < 500
            }
        }
        if (labels.isEmpty()) return regional
        val points = labels.take(limit).map { label ->
            val station = label.kind == "station"
            PhotonFeature(
                PhotonGeometry(listOf(label.at.lon, label.at.lat)),
                PhotonProperties(
                    name = label.name,
                    type = if (label.kind == "locality") "city" else "house",
                    osm_key = if (station) "railway" else null,
                    osm_value = if (station) "station" else null,
                ),
            )
        }
        // Preserve the region's order and rich entries, without letting a full page of distant
        // matches hide the station beside the user.
        val features = if (near != null && labels.first().distance(near) < 5_000) {
            val (local, far) = indexed.partition {
                val (x, y) = it.geometry.coordinates
                distanceM(near, LngLat(x, y)) < 5_000
            }
            local + points.first() + far + points.drop(1)
        } else indexed + points
        val answer = PhotonResponse(features.take(limit), kind_word = found?.kind_word)
        return HttpResponse(200, lenientJson.encodeToString(answer), local = true)
    }

    private suspend fun find(area: OfflineRegion, map: PmTilesReader, words: List<String>, near: LngLat?): List<MapLabel> {
        val cities = towns.get(area.files) { townsIn(area, map) }
        val hits = cities.filterTo(ArrayList()) { it.matches(words) }
        val city = cities.filter { it.words.isNotEmpty() && words.containsAll(it.words) }
            .minWithOrNull(compareByDescending<MapLabel> { it.words.size }.thenBy { it.distance(near) })
            // "Frankfurt Hauptbahnhof" for Frankfurt am Main.
            ?: cities.filter { it.words.firstOrNull() in words }.minByOrNull { it.distance(near) }
        // "Marienplatz München" may match "Marienplatz" only around München itself.
        val rest = words - city?.words.orEmpty().toSet()
        val centers = listOfNotNull(near?.takeIf(area::contains), city?.at).distinct()
        for (center in centers) {
            val (cx, cy) = tile(center.lon, center.lat, 14)
            for (x in cx - 2..cx + 2) for (y in cy - 2..cy + 2) {
                currentCoroutineContext().ensureActive()
                val labels = nearby.get(Triple(area.files, x, y)) {
                    map.tile(14, x, y)?.let { mapLabels(it, 14, x, y, "pois") }
                        .orEmpty().filter { area.contains(it.at) }
                }
                labels.filterTo(hits) {
                    it.matches(words) || (center == city?.at && rest.isNotEmpty() && it.matches(rest))
                }
            }
        }
        return hits
    }

    private suspend fun townsIn(area: OfflineRegion, map: PmTilesReader): List<MapLabel> {
        val tiles = mutableSetOf<Pair<Int, Int>>()
        for (cell in area.cells) {
            val west = cell % CELL_COLS * CELL_DEG - 180
            val south = cell / CELL_COLS * CELL_DEG - 90
            val (left, bottom) = tile(west, south, 9)
            val (right, top) = tile(west + CELL_DEG, south + CELL_DEG, 9)
            for (x in left..right) for (y in top..bottom) tiles += x to y
        }
        return tiles.flatMap { (x, y) ->
            currentCoroutineContext().ensureActive()
            map.tile(9, x, y)?.let { mapLabels(it, 9, x, y, "places") }.orEmpty()
                .filter { it.kind == "locality" && area.contains(it.at) }
        }
    }

    private fun MapLabel.distance(near: LngLat?) = near?.let { distanceM(at, it) } ?: 0.0
    private fun MapLabel.matches(query: List<String>) = query.all { word -> words.any { it.startsWith(word) } }

    private companion object {
        val STOP_PARTS = setOf("platform", "bus_stop", "subway_entrance")
    }
}
