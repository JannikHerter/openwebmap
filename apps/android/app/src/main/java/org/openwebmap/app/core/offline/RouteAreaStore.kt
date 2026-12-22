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
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.CoroutineContext

/** The note of how far a packed download is, beside its part (`data/Unpack.kt` writes it). */
private fun resumeNote(part: File) = File(part.path + ".resume")

/** The area around a route on its way to the phone. */
data class AreaDownload(val area: OfflineRegion, val doneBytes: Long = 0, val failed: Boolean = false)

/**
 * The area of a route the phone would download, but asks first (mobile data): how much it
 * downloads.
 */
class AreaOffer internal constructor(internal val request: AreaRequest, val bytes: Long) {
    val area: OfflineRegion get() = request.area
}

internal class AreaRequest(val area: OfflineRegion, val server: String, val transfer: AreaTransfer?)

internal class AreaTransfer(val layout: AreaLayout, val map: AreaFile, val routing: AreaFile) {
    val done: Long get() = map.done + routing.done

    /** The farthest any try got: a try that ends no farther brought nothing. */
    @Volatile var best = 0L

    // Check both files even when the first one has lost its source.
    fun dropMissingSources() = map.dropMissingSource() or routing.dropMissingSource()
}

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
    // A replacement waits for the cancelled writer to close its files before removing or
    // resuming them. The list lock stays free (e.g. deleting an area during a download).
    private val writer = Mutex()
    private val cleanup: Job
    @Volatile private var job: Job? = null
    @Volatile private var previous: AreaRequest? = null

    /** The cells of this trip's area the user said no to, or stopped: not asked for again in this trip. */
    @Volatile private var declined: List<Int>? = null

    /** Consent belongs to this download, including its build, server and local savings. */
    @Volatile private var accepted: AreaRequest? = null

    /**
     * How many tries in a row brought nothing of an area (by server and cells) by ranges. After
     * `RANGE_TRIES` the phone downloads the whole files, as from a server without layouts: a proxy
     * that drops a header, or a fault in the ranges, must not leave a trip without its area. Until
     * the app restarts.
     */
    private val stuck = ConcurrentHashMap<String, Int>()

    init {
        dir.mkdirs()
        _areas = MutableStateFlow(read())
        areas = _areas.asStateFlow()
        cleanup = scope.launch(io) {
            lock.withLock {
                // what no area of the list owns: an area deleted or a download cut short by the
                // app's end (a download goes on only while the app runs: a trip is short)
                val owned = _areas.value.flatMap {
                    listOf(mapFile(it.region).name, routingFile(it.region).name, indexFile(it.region).name)
                }.toSet() + list.name
                dir.listFiles()?.filter { it.name !in owned }?.forEach { it.delete() }
            }
            prune()
        }
    }

    fun mapFile(area: OfflineRegion) = File(dir, "${area.files}.pmtiles")
    fun routingFile(area: OfflineRegion) = File(dir, "${area.files}.routing.tar")
    private fun indexFile(area: OfflineRegion) = File(dir, "${area.files}.parts")
    private fun part(file: File) = File(file.path + ".part")

    /** The list on the phone, only with areas whose files are all there. */
    private fun read(): List<RouteArea> = runCatching { json.decodeFromString(serializer, list.readText()) }.getOrDefault(emptyList())
        .filter {
            val r = it.region
            r.isArea && isBuildStamp(r.built) && r.id == areaId(r.cells) && mapFile(r).length() == r.mapBytes && routingFile(r).length() == r.routingBytes
        }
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
            indexFile(it.region).delete()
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
        cleanup.join()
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
        val ranged = files is AreaRanges && (stuck[stuckKey(server, cells)] ?: 0) < RANGE_TRIES
        val res = try {
            val query = if (ranged) listOf("layout" to "1") else emptyList()
            http.getFromServer("/tiles/offline/corridor/${cellsName(cells)}.json", query, server)
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiException) {
            return true
        }
        // a gateway whose places service is down (a deploy): later
        if (res.status >= 500) return true
        // (a server without areas, or with no routing tiles there: nothing to download)
        if (!res.ok || server != serverOf() || res.body.length > 256 * 1024) return false
        val info = runCatching { json.decodeFromString(AreaInfo.serializer(), res.body) }.getOrNull() ?: return false
        val area = areaRegion(cells, info) ?: return false
        val layout = info.layout?.takeIf { ranged && it.valid(area) }
        // Even a stopped download can resume on a later trip. Wait for its writer to
        // finish recording the last good bytes before estimating what is left.
        val active = _download.value
        val paused = if (active == null || active.failed) writer.withLock { previous } else null
        val request = paused?.takeIf {
            it.area == area && it.server == server && it.transfer?.layout == layout
        } ?: AreaRequest(area, server, layout?.let { plan(area, server, it) })
        // The dialog stays open while the connection flaps. If its answer came during the
        // requests above, don't ask again or start over.
        val answered = _download.value?.takeIf { it.area.cells == cells && !it.failed }
        if (answered != null) return downloadFailed(cells)
        if (cells == declined || _areas.value.any { it.region.cells == cells }) return false
        if (request.transfer?.dropMissingSources() == true && accepted === request) accepted = null
        // on mobile data only what the user said yes to in this trip (a download begun on Wi-Fi
        // asks for the rest once the phone has left the Wi-Fi)
        if (unmetered() || request === accepted) {
            start(request)
        } else {
            val offer = AreaOffer(request, missingBytes(request))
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

    /** Consult the phone's own indices only. No lookup of a past trip on the server. */
    private fun plan(area: OfflineRegion, server: String, layout: AreaLayout): AreaTransfer {
        val sources = _areas.value.mapNotNull { old ->
            val r = old.region
            if (r.built != area.built || r.cells.none { area.cells.binarySearch(it) >= 0 } ||
                mapFile(r).length() != r.mapBytes || routingFile(r).length() != r.routingBytes
            ) return@mapNotNull null
            AreaIndex.read(indexFile(r), server, old)?.let { r to it }
        }
        val name = "${cellsName(area.cells)}.${area.built}"
        val map = AreaFile("$name.pmtiles", layout.map, false, sources.map { (r, index) ->
            available(mapFile(r), index.layout.map, index.map)
        })
        val routing = AreaFile("$name.routing.tar.gz", layout.routing, true, sources.map { (r, index) ->
            available(routingFile(r), index.layout.routing, index.routing)
        })
        return AreaTransfer(layout, map, routing)
    }

    /** What is still to download of an area: the map, and the routing tiles packed. */
    private fun missingBytes(request: AreaRequest): Long {
        request.transfer?.let { return it.map.missing + it.routing.missing }
        val area = request.area
        if (request !== previous) return area.mapBytes + area.routingGzBytes
        val map = (area.mapBytes - part(mapFile(area)).length()).coerceAtLeast(0)
        // (a packed download goes on from its last whole member: about the share not yet there)
        val done = part(routingFile(area)).length().toDouble() / area.routingBytes
        return map + (area.routingGzBytes * (1 - done.coerceIn(0.0, 1.0))).toLong()
    }

    /** The trip took the area that was offered: downloaded now. */
    fun accept() {
        val offer = _offer.value ?: return
        accepted = offer.request
        // (takes the offer away once the download is there: what waits for the answer sees it)
        start(offer.request)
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
    @Synchronized
    private fun start(request: AreaRequest) {
        val area = request.area
        val downloads = files
        if (downloads == null || request.server != serverOf()) {
            _offer.value = null
            return
        }
        job?.cancel()
        // The user's yes covers this run even if navigation ends before the last range.
        val consented = request === accepted
        // (started once it is `job`: a failure at once is then still shown)
        val next = scope.launch(io, CoroutineStart.LAZY) {
            val me = coroutineContext[Job]
            val ok = writer.withLock {
                try {
                    receive(request, downloads, me, consented)
                } catch (_: LocalBytesLost) {
                    // A deleted or damaged source can make the rest more expensive.
                    if (accepted === request) accepted = null
                    false
                } catch (_: IOException) {
                    false
                }
            }
            _download.update { d ->
                if (job !== me) d else if (ok) null else d?.copy(
                    doneBytes = request.transfer?.done ?: d.doneBytes,
                    failed = true,
                )
            }
        }
        job = next
        // The download first: what waits for the offer's answer finds it there.
        _download.value = AreaDownload(area, request.transfer?.done ?: 0)
        _offer.value = null
        next.start()
    }

    private fun stuckKey(server: String, cells: List<Int>) = "$server/${cellsName(cells)}"

    /** Only tries that get no farther count: in a dead zone each may bring a part of the area. */
    private fun noteTry(key: String, transfer: AreaTransfer) {
        val farther = transfer.done > transfer.best
        stuck[key] = if (farther) 0 else (stuck[key] ?: 0) + 1
        if (farther) transfer.best = transfer.done
    }

    private suspend fun receive(request: AreaRequest, downloads: FileDownloads, me: Job?, consented: Boolean): Boolean {
        val area = request.area
        val server = request.server
        val transfer = request.transfer
        val map = part(mapFile(area))
        val routing = part(routingFile(area))
        // Even identical filenames cannot be resumed across servers or layouts.
        val keep = if (request === previous) setOf(map.name, routing.name) else emptySet()
        dir.listFiles()?.filter { it.name.endsWith(".part") && it.name !in keep }?.forEach {
            if (!it.delete()) return false
            resumeNote(it).delete()
        }
        previous = request
        if (map.length() > area.mapBytes && !map.delete()) return false
        // Unverified tails will be truncated, freeing their space before we write.
        val done = map.length() + routing.length().coerceAtMost(area.routingBytes)
        val missing = area.mapBytes + area.routingBytes - done
        if (missing > Long.MAX_VALUE - SPARE_BYTES || !reserve(missing + SPARE_BYTES)) return false
        val base = "/tiles/offline/corridor/${area.built}/${cellsName(area.cells)}"
        fun allowed() = job === me && serverOf() == server && (consented || unmetered())
        fun progress(done: Long) {
            _download.update { if (job === me && it != null && done > it.doneBytes) it.copy(doneBytes = done) else it }
        }
        val routingProgress: (Long) -> Unit = { progress(area.mapBytes + it) }
        if (transfer != null && downloads is AreaRanges) {
            if (transfer.dropMissingSources()) throw LocalBytesLost()
            var ok = false
            try {
                ok = transfer.map.download(downloads, "$base.pmtiles", server, map, ::allowed, ::progress) &&
                    transfer.routing.download(downloads, "$base.routing.tar.gz", server, routing, ::allowed, routingProgress)
            } finally {
                // (not when the user stopped it, or the Wi-Fi it was allowed on is gone)
                if (!ok && allowed()) noteTry(stuckKey(server, area.cells), transfer)
            }
            if (!ok) return false
        } else {
            if (map.length() < area.mapBytes &&
                (!allowed() || !downloads.download("$base.pmtiles", map, area.mapBytes, server, ::progress))
            ) return false
            if (map.length() != area.mapBytes || !allowed()) return false
            if (!downloads.downloadPacked("$base.routing.tar.gz", routing, area.routingBytes, area.routingGzBytes, server, routingProgress)) return false
        }
        me?.ensureActive()
        return withContext(NonCancellable) {
            lock.withLock {
                if (job !== me || server != serverOf() || map.length() != area.mapBytes || routing.length() != area.routingBytes) return@withLock false
                if (!map.renameTo(mapFile(area))) return@withLock false
                if (!routing.renameTo(routingFile(area))) {
                    mapFile(area).delete()
                    return@withLock false
                }
                resumeNote(routing).delete()
                val hash = transfer?.let {
                    AreaIndex(it.layout, it.map.checksums.toList(), it.routing.checksums.toList()).save(indexFile(area), server)
                }
                val (same, others) = _areas.value.partition { it.region.files == area.files }
                val named = area.asInstalled(same.firstOrNull()?.region)
                replace(areasKept(listOf(RouteArea(named, now(), hash)) + others, now()))
                previous = null
                true
            }
        }
    }

    /**
     * Stops the download of an area (what arrived is thrown away with the app's next start); not
     * started again in this trip.
     */
    @Synchronized
    fun cancel() {
        _download.value?.let { declined = it.area.cells }
        job?.cancel()
        job = null
        _download.value = null
    }

    /** Editing a label does not count as a trip or extend the area's lifetime. */
    suspend fun rename(area: OfflineRegion, name: String): Boolean = withContext(io) {
        lock.withLock {
            val next = _areas.value.map {
                if (it.region.files == area.files) it.copy(region = it.region.copy(localName = name.trim())) else it
            }
            if (!save(next)) return@withLock false
            _areas.value = next
            true
        }
    }

    /** Deletes an area from the phone. Returns the work (a test waits for it). */
    fun delete(area: OfflineRegion): Job = scope.launch(io) {
        lock.withLock { replace(_areas.value.filter { it.region.files != area.files }) }
    }

    private companion object {
        /** Tries by ranges that get no farther before the whole files are downloaded instead. */
        const val RANGE_TRIES = 3

        /** Room to leave on the storage beside an area (as beside a region). */
        const val SPARE_BYTES = 200L * 1024 * 1024
    }
}
