package org.openwebmap.app.core.offline

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.geo.LngLat
import java.io.File
import kotlin.coroutines.CoroutineContext

/** The note of how far a packed download is, beside its part (`data/Unpack.kt` writes it). */
private fun resumeNote(part: File) = File(part.path + ".resume")

/** The area around a route on its way to the phone. */
data class AreaDownload(val area: OfflineRegion, val doneBytes: Long = 0, val failed: Boolean = false)

/**
 * The area of a route the phone would download, but asks first (mobile data): how much it
 * downloads.
 */
data class AreaOffer(val area: OfflineRegion, val bytes: Long)

/**
 * The areas around routes on this phone (`core/offline/RouteAreas.kt`): downloaded when a trip
 * by car starts that no region or area on the phone holds, by itself on Wi-Fi and after asking
 * on mobile data; kept for `AREA_KEEP_MS` after their last trip, at most `AREAS_KEPT`. In their
 * own folder beside the regions', with their own list (`areas.json`): the regions' store and
 * its list know nothing of them.
 */
class RouteAreaStore(
    private val http: Http,
    private val files: FileDownloads?,
    private val scope: CoroutineScope,
    private val dir: File,
    private val io: CoroutineContext = Dispatchers.IO,
    /** Files of an area were deleted: whoever holds one open lets go of it (the routing engine). */
    private val onRemoved: () -> Unit = {},
    private val serverOf: () -> String = { "" },
    /** Whether the connection costs nothing per byte (Wi-Fi): then no need to ask. */
    private val unmetered: () -> Boolean = { true },
    /** Makes room for that many bytes on the storage, false if there isn't that much (`OfflineStore.reserve`). */
    private val reserve: (Long) -> Boolean = { true },
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val list = File(dir, "areas.json")
    private val json = Json { ignoreUnknownKeys = true }
    private val serializer = ListSerializer(RouteArea.serializer())

    private val _areas: MutableStateFlow<List<RouteArea>>

    /** The areas on the phone, the one used most recently first. */
    val areas: StateFlow<List<RouteArea>>

    private val _download = MutableStateFlow<AreaDownload?>(null)
    val download: StateFlow<AreaDownload?> = _download.asStateFlow()

    private val _offer = MutableStateFlow<AreaOffer?>(null)

    /** An area waiting for a yes (mobile data). */
    val offer: StateFlow<AreaOffer?> = _offer.asStateFlow()

    /** The list and the files it names change together. */
    private val lock = Mutex()
    @Volatile private var job: Job? = null

    /** The cells of this trip's area the user said no to, or stopped: not asked for again in this trip. */
    @Volatile private var declined: List<Int>? = null

    /** The cells of this trip's area the user said yes to on mobile data. */
    @Volatile private var accepted: List<Int>? = null

    init {
        dir.mkdirs()
        _areas = MutableStateFlow(read())
        areas = _areas.asStateFlow()
        scope.launch(io) {
            lock.withLock {
                // what no area of the list owns: an area deleted or a download cut short by the
                // app's end (a download goes on only while the app runs: a trip is short)
                val owned = _areas.value.flatMap { listOf(mapFile(it.region).name, routingFile(it.region).name) }.toSet() + list.name
                dir.listFiles()?.filter { it.name !in owned }?.forEach { it.delete() }
            }
            prune()
        }
    }

    fun mapFile(area: OfflineRegion) = File(dir, "${area.files}.pmtiles")
    fun routingFile(area: OfflineRegion) = File(dir, "${area.files}.routing.tar")
    private fun part(file: File) = File(file.path + ".part")

    /** The list on the phone, only with areas whose files are all there. */
    private fun read(): List<RouteArea> = runCatching { json.decodeFromString(serializer, list.readText()) }.getOrDefault(emptyList())
        .filter { it.region.isArea && mapFile(it.region).length() == it.region.mapBytes && routingFile(it.region).length() == it.region.routingBytes }
        .sortedByDescending { it.usedAtMs }

    private fun save(areas: List<RouteArea>): Boolean = runCatching {
        val next = File(dir, "areas.json.tmp")
        next.writeText(json.encodeToString(serializer, areas))
        check(next.renameTo(list))
    }.isSuccess

    /** Lists `next` and deletes the files of the areas it no longer names. */
    private fun replace(next: List<RouteArea>) {
        val gone = _areas.value.filter { a -> next.none { it.region.files == a.region.files } }
        // a list that could not be written: the next start finds the files gone, and leaves
        // their areas out the same way
        save(next)
        _areas.value = next
        gone.forEach {
            mapFile(it.region).delete()
            routingFile(it.region).delete()
        }
        if (gone.isNotEmpty()) onRemoved()
    }

    /** Away with the areas unused for too long. */
    private suspend fun prune() = lock.withLock {
        val kept = areasKept(_areas.value, now())
        if (kept.size != _areas.value.size) replace(kept)
    }

    /**
     * A trip by car (with a connection) along `shape`: if no region or area on the phone holds
     * it, its area is downloaded (on Wi-Fi) or offered (on mobile data: this waits for the
     * answer); if an area holds it, that one counts as used now. `regions`: the regions on the
     * phone. Returns when the area is on the phone, not wanted or not to be had, or its download
     * failed: true if it is worth trying again (no answer from the server, a download cut off in
     * a dead zone that Android still counts as connected).
     */
    suspend fun prepare(shape: List<LngLat>, regions: List<OfflineRegion>): Boolean = withContext(io) { prepareHere(shape, regions) }

    private suspend fun prepareHere(shape: List<LngLat>, regions: List<OfflineRegion>): Boolean {
        prune()
        val covering = coveredBy(regions + _areas.value.map { it.region }, shape)
        if (covering != null) {
            if (covering.isArea) touch(covering)
            return false
        }
        val cells = cellsAlong(shape)
        if (cells.isEmpty() || cells == declined) return false
        // a route longer than an area: its area is that of its beginning
        _areas.value.firstOrNull { it.region.cells == cells }?.let {
            touch(it.region)
            return false
        }
        val running = _download.value?.takeIf { it.area.cells == cells }
        // on its way already
        if (running != null && !running.failed) return downloadFailed(cells)
        val server = serverOf()
        val res = try {
            http.get("/tiles/offline/corridor/${cellsName(cells)}.json")
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiException) {
            return true
        }
        // a gateway whose places service is down (a deploy): later
        if (res.status >= 500) return true
        // (a server without areas, or with no routing tiles there: nothing to download)
        if (!res.ok || server != serverOf()) return false
        val info = runCatching { json.decodeFromString(AreaInfo.serializer(), res.body) }.getOrNull() ?: return false
        val area = areaRegion(cells, info) ?: return false
        // on mobile data only what the user said yes to in this trip (a download begun on Wi-Fi
        // asks for the rest once the phone has left the Wi-Fi)
        if (unmetered() || cells == accepted) {
            start(area)
        } else {
            val offer = AreaOffer(area, missingBytes(area))
            _offer.value = offer
            // the answer: a yes starts the download
            _offer.first { it !== offer }
            if (_download.value?.area?.cells != cells) return false
        }
        return downloadFailed(cells)
    }

    /** Waits for the download of `cells` to end: true if it failed. */
    private suspend fun downloadFailed(cells: List<Int>): Boolean {
        val end = _download.first { it == null || it.failed || it.area.cells != cells }
        return end != null && end.failed && end.area.cells == cells
    }

    /** A trip ended or another began: what was asked or said no to in the last one is over. */
    fun tripEnded() {
        declined = null
        accepted = null
        _offer.value = null
    }

    /** What is still to download of an area: the map, and the routing tiles packed. */
    private fun missingBytes(area: OfflineRegion): Long {
        val map = (area.mapBytes - part(mapFile(area)).length()).coerceAtLeast(0)
        // (a packed download goes on from its last whole member: about the share not yet there)
        val done = part(routingFile(area)).length().toDouble() / area.routingBytes
        return map + (area.routingGzBytes * (1 - done.coerceIn(0.0, 1.0))).toLong()
    }

    /** The trip took the area that was offered: downloaded now. */
    fun accept() {
        val offer = _offer.value ?: return
        accepted = offer.area.cells
        // (takes the offer away once the download is there: what waits for the answer sees it)
        start(offer.area)
    }

    /** Not now: the area isn't downloaded (asked again on the next trip). */
    fun decline() {
        val offer = _offer.value ?: return
        declined = offer.area.cells
        // (what was begun on Wi-Fi doesn't go on now)
        _download.update { d -> d?.takeUnless { it.failed && it.area.cells == offer.area.cells } }
        _offer.value = null
    }

    private suspend fun touch(area: OfflineRegion) = lock.withLock {
        val next = _areas.value.map { if (it.region.files == area.files) it.copy(usedAtMs = now()) else it }.sortedByDescending { it.usedAtMs }
        if (next != _areas.value) {
            save(next)
            _areas.value = next
        }
    }

    /** Downloads an area (one at a time: a newer trip's replaces an older one's on its way). */
    fun start(area: OfflineRegion) {
        val downloads = files
        if (downloads == null) {
            _offer.value = null
            return
        }
        job?.cancel()
        // (the download first: what waits for the offer's answer finds it there)
        _download.value = AreaDownload(area)
        _offer.value = null
        val server = serverOf()
        // (started once it is `job`: a failure at once is then still shown)
        val next = scope.launch(io, CoroutineStart.LAZY) {
            val me = coroutineContext[Job]
            fun failed(done: Long) {
                if (job === me) _download.value = AreaDownload(area, done, failed = true)
            }
            val map = part(mapFile(area))
            val routing = part(routingFile(area))
            // what was begun of another area's download: of no use now
            val mine = setOf(map.name, routing.name)
            dir.listFiles()?.filter { it.name.endsWith(".part") && it.name !in mine }?.forEach {
                it.delete()
                resumeNote(it).delete()
            }
            val missing = (area.mapBytes - map.length()).coerceAtLeast(0) + (area.routingBytes - routing.length()).coerceAtLeast(0)
            if (!reserve(missing + SPARE_BYTES)) return@launch failed(0)
            val base = "/tiles/offline/corridor/${area.built}/${cellsName(area.cells)}"
            if (map.length() > area.mapBytes) map.delete()
            if (map.length() < area.mapBytes &&
                !downloads.download("$base.pmtiles", map, area.mapBytes, server) { d -> progress(me, area, d) }
            ) {
                return@launch failed(map.length())
            }
            ensureActive()
            if (map.length() != area.mapBytes) {
                map.delete()
                return@launch failed(0)
            }
            val ok = downloads.downloadPacked("$base.routing.tar.gz", routing, area.routingBytes, area.routingGzBytes, server) { d ->
                progress(me, area, area.mapBytes + d)
            }
            ensureActive()
            if (!ok || routing.length() != area.routingBytes) return@launch failed(area.mapBytes + routing.length())
            withContext(NonCancellable) {
                lock.withLock {
                    if (!map.renameTo(mapFile(area)) || !routing.renameTo(routingFile(area))) return@withLock
                    resumeNote(routing).delete()
                    val others = _areas.value.filter { it.region.files != area.files }
                    replace(areasKept(listOf(RouteArea(area, now())) + others, now()))
                }
            }
            if (job === me) _download.value = null
        }
        job = next
        next.start()
    }

    private fun progress(me: Job?, area: OfflineRegion, done: Long) {
        if (job === me) _download.update { it?.copy(doneBytes = done) }
    }

    /**
     * Stops the download of an area (what arrived is thrown away with the app's next start); not
     * started again in this trip.
     */
    fun cancel() {
        _download.value?.let { declined = it.area.cells }
        job?.cancel()
        job = null
        _download.value = null
    }

    /** Deletes an area from the phone. Returns the work (a test waits for it). */
    fun delete(area: OfflineRegion): Job = scope.launch(io) {
        lock.withLock { replace(_areas.value.filter { it.region.files != area.files }) }
    }

    private companion object {
        /** Room to leave on the storage beside an area (as beside a region). */
        const val SPARE_BYTES = 200L * 1024 * 1024
    }
}
