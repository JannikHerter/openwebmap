package org.openwebmap.app.data

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.storage.StorageManager
import android.util.Log
import com.valhalla.valhalla.Valhalla
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.offline.AreaRanges
import org.openwebmap.app.core.offline.OfflineBox
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.RegionOffer
import org.openwebmap.app.core.offline.RouteEngine
import org.openwebmap.app.core.offline.cellsName
import org.openwebmap.app.core.offline.encodeRegions
import org.openwebmap.app.core.offline.isBuildStamp
import org.openwebmap.app.core.offline.isRegionId
import org.openwebmap.app.core.offline.poisOf
import org.openwebmap.app.core.offline.parseRegions
import org.openwebmap.app.core.offline.regionOffer
import java.io.File
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext

/**
 * One file of a region's download: from `path` on the server into `file`, `bytes` large;
 * `packed` > 0: `path` is it packed, that large (`downloadPacked`).
 */
private data class Piece(val path: String, val file: File, val bytes: Long, val packed: Long = 0)

/** A region on its way to the phone. */
data class OfflineDownload(
    val region: OfflineRegion,
    val doneBytes: Long = 0,
    /** Why it stopped, if it did. */
    val problem: Problem? = null,
    /** Android's scheduled job owns this transfer instead of the foreground service. */
    val automatic: Boolean = false,
    /** In tap order, excluding the current region. */
    val queued: List<OfflineRegion> = emptyList(),
) {
    enum class Problem { FAILED, NO_SPACE, WIFI_REQUIRED }

    val showsNotification: Boolean get() = (!automatic || queued.isNotEmpty()) && problem == null
}

internal fun OfflineDownload?.scheduled(id: String) =
    this != null && ((problem == null && region.id == id) || queued.any { it.id == id })

/**
 * The regions on this phone: their files (the app's own folder on the shared storage, which
 * Android removes with the app), the list of what is complete, and the one download at a time.
 *
 * A build of a region has its own file names, on the server and here (`OfflineRegion.files`):
 * what is on its way can only ever be continued with bytes of the same build, and a region
 * stays usable until its newer build is complete.
 */
class OfflineStore(
    private val context: Context,
    private val http: Http,
    private val files: FileDownloads?,
    private val scope: CoroutineScope,
    /** Where the regions are kept; a test names its own folder. */
    private val dir: File,
    /** Where the work on the files runs: a region is gigabytes, not for the screen's thread. */
    private val io: CoroutineContext = Dispatchers.IO,
    /** Files of a region were deleted: whoever holds one open lets go of it (the routing engine). */
    private val onRemoved: () -> Unit = {},
    /** Null blocks the download, an empty context lets Android choose the network. */
    private val downloadContext: () -> CoroutineContext? = { EmptyCoroutineContext },
    /** The server asked: a list of one server's builds says nothing about another's. */
    private val serverOf: () -> String = { "" },
) {
    private val manifest = File(dir, "installed.json")
    private val _installed: MutableStateFlow<List<OfflineRegion>>

    /** Complete regions: all their files are there. */
    val installed: StateFlow<List<OfflineRegion>>

    private val _download = MutableStateFlow<OfflineDownload?>(null)
    val download: StateFlow<OfflineDownload?> = _download.asStateFlow()

    /** A stopped download can still be on screen until its error is dismissed. */
    private fun runningId() = _download.value?.takeIf { it.problem == null }?.region?.id

    private val _begun = MutableStateFlow<Map<String, Long>>(emptyMap())

    /**
     * What is on the phone of downloads that were stopped or cut off, by region id, in bytes:
     * to go on from, or to throw away (`delete`).
     */
    val begun: StateFlow<Map<String, Long>> = _begun.asStateFlow()

    private val _begunElsewhere = MutableStateFlow<Map<String, Long>>(emptyMap())

    /**
     * The same of downloads begun from another server than the one set now: not to be
     * continued from this one, but taking room, so they can be thrown away (`discard(id,
     * elsewhere = true)`).
     */
    val begunElsewhere: StateFlow<Map<String, Long>> = _begunElsewhere.asStateFlow()

    /** Looks again at what was begun (the server setting changed: which is whose changes). */
    fun refreshBegun() {
        waiting.values.removeAll { it.server != serverOf() }
        publishQueue()
        head = head?.takeIf { it.server == serverOf() }
        scope.launch(io) { noteBegun() }
    }

    /** The last download job. Progress from a job still closing a file is ignored. */
    @Volatile
    private var job: Job? = null

    /** One download writes at a time: a stopped one has closed its file before the next begins. */
    private val transfers = Mutex()

    /** The open file may still be using mobile data after Wi-Fi becomes the default. */
    private var transferringOn: CoroutineContext? = null

    /** The list and the files it names change together. */
    private val list = Mutex()

    /**
     * Stopping a download and its last step (both files become the region) exclude each
     * other: whichever comes first is what happens. Guards `committing`.
     */
    private val decision = Any()
    private var committing = false

    init {
        dir.mkdirs()
        _installed = MutableStateFlow(readManifest())
        installed = _installed.asStateFlow()
        // files no region of the list owns (an update or a deletion that was cut short by the
        // app's end); what was begun of a download stays, to go on from
        scope.launch(io) {
            list.withLock {
                val owned = _installed.value.flatMap { r ->
                    filesOf(r).map(File::getName) + listOf(regionIndex(mapFile(r)).name, regionIndex(routingFile(r)).name)
                }.toSet()
                dir.listFiles()?.filter { REGION_FILE.any(it.name::endsWith) && it.name !in owned }?.forEach { it.delete() }
                // notes of a server whose parts are gone, and of how far a packed part is
                val parts = dir.listFiles().orEmpty().filter { it.name.endsWith(".part") }
                val begun = parts.map(::buildOfPart).toSet()
                dir.listFiles()?.filter { it.name.endsWith(".server") && it.name.removeSuffix(".server") !in begun }?.forEach { it.delete() }
                val notes = parts.flatMap { listOf(resumeNote(it).name, regionIndex(it).name) }.toSet()
                dir.listFiles()?.filter { (it.name.endsWith(".part.resume") || it.name.endsWith(".part.parts")) && it.name !in notes }?.forEach { it.delete() }
            }
            noteBegun()
        }
    }

    /**
     * Looks at what is there of downloads that were begun (after anything that changes it).
     * One look at a time: the last one to finish is the newest.
     */
    @Synchronized
    private fun noteBegun() {
        val running = runningId()
        val server = serverOf()
        // what was begun from this server, and from others
        val (here, elsewhere) = dir.listFiles().orEmpty()
            .filter { it.name.endsWith(".part") && it.length() > 0 }
            .partition { (serverOfPart(it) ?: server) == server }
        fun bytesById(parts: List<File>) = parts.groupBy { it.name.substringBefore('.') }
            .filterKeys { it != running && isRegionId(it) }
            .mapValues { (_, files) -> files.sumOf { it.length() } }
        _begun.value = bytesById(here)
        _begunElsewhere.value = bytesById(elsewhere)
    }

    fun mapFile(region: OfflineRegion) = File(dir, "${region.files}.pmtiles")
    fun poisFile(region: OfflineRegion) = File(poisOf(mapFile(region).path))
    fun routingFile(region: OfflineRegion) = File(dir, "${region.files}.routing.tar")
    fun searchFile(region: OfflineRegion) = File(dir, "${region.files}.search.sqlite")

    /** The files of a region on the phone (its extra POIs and search index only where it has them). */
    private fun filesOf(region: OfflineRegion) = listOfNotNull(
        mapFile(region), poisFile(region).takeIf { region.poisBytes > 0 }, routingFile(region), searchFile(region).takeIf { region.searchReadable },
    )
    private fun part(file: File) = File(file.path + ".part")
    private fun partsOf(id: String) = dir.listFiles()?.filter { it.name.startsWith("$id.") && it.name.endsWith(".part") }.orEmpty()

    /**
     * Which server a begun download is of: `<id>.<build>.server` beside its parts. A list of
     * another server says nothing about it (it is not removed by that list), and it is not
     * continued with another server's bytes.
     */
    private fun serverFile(files: String) = File(dir, "$files.server")
    private fun buildOfPart(part: File) = part.name.removeSuffix(".part").removeSuffix(".pmtiles").removeSuffix(".pois").removeSuffix(".routing.tar").removeSuffix(".search.sqlite")
    private fun serverOfPart(part: File): String? = runCatching { serverFile(buildOfPart(part)).readText() }.getOrNull()

    /** Deletes parts (with the note of how far a packed one is), and the note of their server once no part of that build is left. */
    private fun deleteParts(parts: List<File>) {
        parts.forEach {
            it.delete()
            resumeNote(it).delete()
            regionIndex(it).delete()
        }
        parts.map(::buildOfPart).distinct().forEach { files ->
            if (dir.listFiles()?.none { it.name.startsWith("$files.") && it.name.endsWith(".part") } != false) serverFile(files).delete()
        }
    }

    private fun readManifest(): List<OfflineRegion> {
        val listed = runCatching { parseRegions(manifest.readText()) }.getOrDefault(emptyList())
        // only what is really there (the user may have cleared the folder); a search index that
        // is missing or cut short takes only itself away: the map and routes work without it,
        // and "Update" brings it back
        return listed.filter { mapFile(it).length() == it.mapBytes && routingFile(it).length() == it.routingBytes }
            .map { if (!it.searchReadable || searchFile(it).length() == it.searchBytes) it else it.copy(searchBytes = 0) }
            // (so do its extra POIs: the map works without them)
            .map { if (it.poisBytes == 0L || poisFile(it).length() == it.poisBytes) it else it.copy(poisBytes = 0) }
    }

    /**
     * Writes the list beside the old one and puts it in its place in one step: the app's end
     * in the middle leaves the old list, not half a file. False if it could not be written.
     */
    private fun saveManifest(regions: List<OfflineRegion>): Boolean = runCatching {
        val next = File(dir, "installed.json.tmp")
        next.writeText(encodeRegions(regions))
        check(next.renameTo(manifest))
    }.isSuccess

    /** What the server offers; null when it can't be asked (offline, or a server without regions). */
    suspend fun available(): List<OfflineRegion>? = available(null)?.regions

    private suspend fun available(layoutFor: String?, prune: Boolean = true): RegionOffer? {
        val asked = ++listsAsked
        val server = serverOf()
        suspend fun fetch(query: List<Pair<String, String>>): RegionOffer? {
            val res = http.getFromServer("/tiles/offline/regions.json", query, server)
            return if (res.ok && (query.isEmpty() || res.body.length <= 512 * 1024)) regionOffer(res.body) else null
        }
        // Old gateways ignore the query. On an HTTP error from the optional
        // handler, try the static list. A lost connection still costs one timeout.
        val offer = try {
            val answer = if (layoutFor != null && isRegionId(layoutFor)) {
                withContext(io) { fetch(listOf("layout" to layoutFor)) }
            } else null
            if (server != serverOf()) return null
            answer ?: fetch(emptyList()) ?: return null
        } catch (_: ApiException) {
            return null
        }
        val offered = offer.regions
        // a server that is no longer the one set: its answer says nothing now (not even to
        // the download it was asked for)
        if (server != serverOf()) return null
        // the newest list there is: a later question's answer counts over an earlier one's
        synchronized(this) {
            if (asked > newestAsked || newestServer != server) {
                newestAsked = asked
                newestList = offered
                newestServer = server
            }
        }
        // A background check leaves unrelated, unfinished downloads alone.
        if (!prune) return offer
        // a begun download of a build this server lists is this server's, also when noted
        // under another address of it (a build's name is its own: no other server has one)
        val listed = offered.map { it.files }.toSet()
        val renoted = dir.listFiles().orEmpty().filter {
            it.name.endsWith(".server") && it.name.removeSuffix(".server") in listed && runCatching { it.readText() }.getOrNull() != server
        }
        if (renoted.isNotEmpty()) {
            renoted.forEach { runCatching { it.writeText(server) } }
            noteBegun()
        }
        // a list asked for before another one is of a while ago: it says nothing about which
        // builds are still wanted
        if (asked != listsAsked) return offer
        // what was begun of a build the server no longer has can never be finished: of a
        // region it dropped, or of an older build of one it built anew
        scope.launch(io) {
            // not while a download sets up or writes its files (one asked after this list
            // has them, and this list is then not the newest any more)
            transfers.withLock {
                // … unless the list was asked for again meanwhile (its answer decides then), or
                // another server was set
                if (asked != listsAsked || server != serverOf()) return@launch
                val wanted = offered.flatMap { r -> filesOf(r).map { part(it).name } }.toSet()
                val running = runningId()
                // only what was begun of this server's builds (another server's stays for its list)
                deleteParts(
                    dir.listFiles().orEmpty().filter {
                        it.name.endsWith(".part") && it.name !in wanted && it.name.substringBefore('.') != running &&
                            OfflineBox.fromId(it.name.substringBefore('.')) == null &&
                            (serverOfPart(it) ?: server) == server
                    },
                )
                noteBegun()
            }
        }
        return offer
    }

    /** Ask only for the size and build of the selected cells, never for a precise position. */
    suspend fun estimate(box: OfflineBox, name: String, server: String): OfflineRegion? {
        if (!box.supported || server != serverOf()) return null
        val res = try {
            http.getFromServer("/tiles/offline/corridor/${cellsName(box.cells)}.json", emptyList(), server)
        } catch (_: ApiException) {
            return null
        }
        return if (res.ok && server == serverOf()) box.region(res.body, name) else null
    }

    /** How many times the server's list was asked for: only the newest answer prunes. */
    @Volatile
    private var listsAsked = 0

    /** The answer to the latest question that was answered, and which question it was. */
    private var newestAsked = 0
    private var newestList: List<OfflineRegion>? = null
    private var newestServer: String? = null

    /** The newest list there is of the server set now (none of another one). */
    private fun newest(): List<OfflineRegion>? = synchronized(this) { newestList?.takeIf { newestServer == serverOf() } }

    /** Main owns the queue. A picked area keeps its quoted build, a catalogue entry refreshes on its turn. */
    private data class Request(
        val region: OfflineRegion,
        val server: String,
        val onList: ((List<OfflineRegion>) -> Unit)? = null,
    )

    private val waiting = linkedMapOf<String, Request>()
    private var head: Request? = null

    private fun queued() = waiting.values.map { it.region }
    private fun publishQueue() = _download.update { it?.copy(queued = queued()) }

    /**
     * Counts, per region, what the user asked for last: a download, or the end of one (stop,
     * discard, delete). Deleting one region takes back no download of another.
     */
    private val wishes = java.util.concurrent.ConcurrentHashMap<String, Int>()
    private fun wish(id: String): Int = wishes.merge(id, 1, Int::plus)!!

    fun startNewest(region: OfflineRegion, onList: (List<OfflineRegion>) -> Unit = {}) =
        startNewest(listOf(region), onList)

    fun startNewest(regions: List<OfflineRegion>, onList: (List<OfflineRegion>) -> Unit) {
        val server = serverOf()
        enqueue(regions.map { Request(it, server, onList) })
    }

    /** Download exactly the build shown by the area picker. */
    fun start(region: OfflineRegion, server: String = serverOf()) {
        enqueue(listOf(Request(region, server)))
    }

    private fun enqueue(requests: List<Request>) {
        if (files == null) return
        val current = download.value
        val active = runningId()
        val added = requests.distinctBy { it.region.id }.filter { (region, server) ->
            server == serverOf() && isRegionId(region.id) && isBuildStamp(region.built) &&
                region.id != active && region.id !in waiting
        }
        if (added.isEmpty()) return
        for (request in added) {
            wish(request.region.id)
            waiting[request.region.id] = request
        }
        if (active != null) return publishQueue()

        // Another tap resumes a paused batch. If space ran out, let a smaller request
        // through first and keep the large one for later.
        val retry = added.find { it.region.id == current?.region?.id }
        val paused = head?.takeIf { current != null && (current.queued.isNotEmpty() || current.problem == OfflineDownload.Problem.WIFI_REQUIRED) }
        val first = when {
            retry != null -> retry
            paused == null -> added.first()
            current?.problem == OfflineDownload.Problem.NO_SPACE -> {
                waiting[paused.region.id] = paused
                added.first()
            }
            else -> paused
        }
        waiting.remove(first.region.id)
        begin(first)
    }

    /** Move directly to the next region so the foreground service never stops between files. */
    private fun advance(paused: OfflineDownload.Problem? = null) {
        val next = waiting.values.firstOrNull { it.server == serverOf() }
        head = next
        if (next == null) {
            waiting.clear()
            _download.value = null
            return
        }
        waiting.remove(next.region.id)
        // Removing the head of a paused queue isn't consent to restart the remaining downloads.
        if (paused != null) _download.value = OfflineDownload(next.region, problem = paused, queued = queued())
        else begin(next)
    }

    private fun begin(request: Request, automatic: Boolean = false): Job? {
        val region = request.region
        head = request.takeUnless { automatic }
        if (downloadContext() == null) {
            if (!automatic) _download.value = OfflineDownload(region, problem = OfflineDownload.Problem.WIFI_REQUIRED, queued = queued())
            return null
        }
        _download.value = OfflineDownload(region, automatic = automatic, queued = queued())
        // One cancellable job from the catalogue lookup through installation. A cancelled
        // job may still be closing its file, but cannot advance its replacement's queue.
        val mine = scope.launch(start = CoroutineStart.LAZY) {
            val result = try {
                if (request.onList == null) transfer(region, request.server, true, null, automatic)
                else newestBuild(request, request.onList)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("OpenWebMap", "region download failed", e)
                OfflineDownload(region, problem = OfflineDownload.Problem.FAILED)
            }
            ensureActive()
            // The file API reports an outage and a single broken file alike. Keep the queue
            // intact until another tap instead of trying every region on a dead connection.
            if (automatic || result == null) advance()
            else _download.value = result.copy(queued = queued())
            scope.launch(io) { noteBegun() }
        }
        job = mine
        mine.start()
        return mine
    }

    private suspend fun newestBuild(request: Request, onList: (List<OfflineRegion>) -> Unit): OfflineDownload? {
        val region = request.region
        val answer = try {
            val newFiles = installed.value.none { it.files == region.files }
            available(region.id.takeIf { files is AreaRanges && newFiles })
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        currentCoroutineContext().ensureActive()
        if (serverOf() != request.server) return null
        // Prefer a newer answer that overtook this one. Without any list, keep other builds' parts.
        val list = newest() ?: answer?.regions
        if (list != null) onList(list)
        val build = if (list == null) region else list.firstOrNull { it.id == region.id } ?: return null
        _download.update { it?.copy(region = build) }
        return transfer(build, request.server, list != null, answer?.layouts, automatic = false)
    }

    /**
     * Called on Main like the download buttons. Asks for the list once, with no fallback to a
     * cached one. A tap while waiting for the list or another region takes priority over this run.
     */
    internal suspend fun updateInstalled(allowed: () -> Boolean) {
        val server = serverOf()
        // A picked area is in no catalogue: checking it would tell the server its cells every day.
        val regions = installed.value.filter { OfflineBox.fromId(it.id) == null }
        fun busy() = runningId() != null || waiting.isNotEmpty() || files == null
        if (regions.isEmpty() || busy() || downloadContext() == null || !allowed()) return
        val before = wishes.toMap()
        available(null, prune = false) ?: return
        for (region in regions) {
            currentCoroutineContext().ensureActive()
            if (!allowed() || serverOf() != server || busy()) return
            if (region !in installed.value || wishes[region.id] != before[region.id]) continue
            val next = newest()?.firstOrNull { region.updatedBy(it) } ?: continue
            // Builds start with a UTC timestamp. Leave a rollback or loss of offline
            // search/POIs to the user's explicit Update button.
            if (next.built < region.built || (region.searchReadable && !next.searchReadable) ||
                (region.poisBytes > 0 && next.poisBytes == 0L)
            ) continue
            val transfer = begin(Request(next, server), automatic = true) ?: return
            try {
                transfer.join()
                if (transfer.isCancelled) return
            } finally {
                // A stopped job must stop its network call, never a later manual download.
                if (job === transfer && download.value?.automatic == true) cancel()
            }
        }
    }

    private suspend fun transfer(
        region: OfflineRegion, server: String, pruneOthers: Boolean, layouts: JsonArray?, automatic: Boolean,
    ): OfflineDownload? {
        val downloads = checkNotNull(files)
        val owner = currentCoroutineContext()[Job]
        return withContext(io) {
            fun stop(done: Long, problem: OfflineDownload.Problem) = OfflineDownload(region, done, problem)
            noteBegun()
            // a download that was stopped a moment ago has closed its file by then
            transfers.withLock {
                val base = OfflineBox.fromId(region.id)?.let { "/tiles/offline/corridor/${region.built}/${cellsName(it.cells)}" }
                    ?: "/tiles/offline/${region.files}"
                val parts = listOfNotNull(
                    Piece("$base.pmtiles", mapFile(region), region.mapBytes),
                    Piece("/tiles/offline/${region.files}.pois.pmtiles", poisFile(region), region.poisBytes).takeIf { region.poisBytes > 0 },
                    // the routing tiles packed where the server has them so (unpacked on the
                    // way: the same file), else as they are
                    if (region.routingGzBytes > 0) Piece("$base.routing.tar.gz", routingFile(region), region.routingBytes, region.routingGzBytes)
                    else Piece("/tiles/offline/${region.files}.routing.tar", routingFile(region), region.routingBytes),
                    // (an index only a newer app reads is not downloaded: map and routes work without it)
                    Piece("/tiles/offline/${region.files}.search.sqlite", searchFile(region), region.searchBytes).takeIf { region.searchReadable },
                )
                // what was begun of another build of this region is of no use any more (of
                // this server's: another server's waits for its list); what was begun of this
                // build goes on, also when noted under another address (a build's name is its
                // own, scripts/data/build-offline.sh: no other server has one of that name) —
                // once this server's list names the build; without that, another server's
                // begun download is left as it is (not this server's to continue or prune)
                // (of the server the download is for; set another meanwhile: nothing touched)
                if (serverOf() != server) return@withContext stop(0, OfflineDownload.Problem.FAILED)
                val noted = serverOfPart(part(parts.first().file))
                if (noted != null && noted != server && newest()?.any { it.files == region.files } != true) {
                    return@withContext stop(0, OfflineDownload.Problem.FAILED)
                }
                fun have(file: File, bytes: Long) = file.length() == bytes
                val mineNames = parts.map { part(it.file).name }
                if (pruneOthers) deleteParts(partsOf(region.id).filter { it.name !in mineNames && (serverOfPart(it) ?: server) == server })
                runCatching { serverFile(region.files).writeText(server) }
                for ((_, file, bytes) in parts) {
                    if (part(file).length() > bytes) {
                        part(file).delete()
                        resumeNote(part(file)).delete()
                    }
                }
                val missing = parts.sumOf { (_, file, bytes) -> if (have(file, bytes)) 0L else bytes - part(file).length() }
                val had = region.bytes - missing
                // Only an explicit download may ask Android to evict other apps' caches.
                @SuppressLint("UsableSpace")
                val room = missing in 0..Long.MAX_VALUE - SPARE_BYTES &&
                    if (automatic) missing <= dir.usableSpace - SPARE_BYTES else reserve(missing + SPARE_BYTES)
                if (!room) return@withContext stop(had, OfflineDownload.Problem.NO_SPACE)
                // An automatic update asks for its layout only now: a phone without room for it
                // must not name the region to the server every day.
                val wantsLayout = automatic && downloads is AreaRanges &&
                    !(have(mapFile(region), region.mapBytes) && have(routingFile(region), region.routingBytes))
                val plans = RegionLayout.read(if (wantsLayout) available(region.id, prune = false)?.layouts else layouts, region)
                var before = 0L
                for ((path, file, bytes, packed) in parts) {
                    // another server set meanwhile: not one file from each
                    if (serverOf() != server) return@withContext stop(before, OfflineDownload.Problem.FAILED)
                    val part = part(file)
                    // (a packed part is complete only once its note says so: downloadPacked knows)
                    if (!have(file, bytes) && (packed > 0 || part.length() < bytes)) {
                        ensureActive()
                        val base = before
                        val progress = { done: Long ->
                            _download.update { if (job === owner) it?.copy(doneBytes = maxOf(it.doneBytes, base + done)) else it }
                        }
                        val layout = plans.firstOrNull { it.name == path.substringAfterLast('/') }
                        val network = synchronized(decision) { downloadContext().also { transferringOn = it } }
                            ?: return@withContext stop(before + part.length(), OfflineDownload.Problem.WIFI_REQUIRED)
                        val ok = try {
                            withContext(network) {
                                val assembled = if (layout != null && downloads is AreaRanges && (part.length() == 0L || noted == server)) {
                                    downloadWithLayout(layout, region, downloads, server, part, { serverOf() == server }, progress)
                                } else null
                                assembled ?: if (packed > 0) downloads.downloadPacked(path, part, bytes, packed, server, progress)
                                else {
                                    // (the note of a packed download of it before: not of what comes now)
                                    resumeNote(part).delete()
                                    downloads.download(path, part, bytes, server, progress)
                                }
                            }
                        } finally {
                            synchronized(decision) { transferringOn = null }
                        }
                        // stopped meanwhile: nothing more of this download, whatever arrived
                        ensureActive()
                        if (!ok || part.length() != bytes) {
                            // a file of another size than its list says is not one to keep
                            if (ok) part.delete()
                            return@withContext stop(before + part.length(), OfflineDownload.Problem.FAILED)
                        }
                    }
                    before += bytes
                }
                // all are complete: only now they become the region (and replace an older
                // build). Stopped before this point: nothing of it; from here on it happens.
                if (serverOf() != server) return@withContext stop(before, OfflineDownload.Problem.FAILED)
                synchronized(decision) {
                    ensureActive()
                    committing = true
                }
                val replaced = try {
                    withContext(NonCancellable) { commit(region, parts.map { it.file to it.bytes }, automatic) }
                } finally {
                    synchronized(decision) { committing = false }
                }
                if (replaced == null) return@withContext stop(0, OfflineDownload.Problem.FAILED)
                if (replaced) onRemoved()
                null
            }
        }
    }

    /**
     * The files of a complete download become the region. Whether an older build was replaced
     * by it; null if that failed (the region that was there stays the region).
     */
    private suspend fun commit(region: OfflineRegion, files: List<Pair<File, Long>>, automatic: Boolean): Boolean? = list.withLock {
        // A deletion already queued when the check started may have finished meanwhile.
        if (automatic && _installed.value.none { it.id == region.id }) return null
        // the files of regions on the phone: an update of the same build (its search index
        // added) shares them, and must not take them along when it fails
        val inUse = _installed.value.flatMap { filesOf(it) }.toSet()
        fun undo() = files.forEach { (file, _) -> if (file !in inUse) file.delete() }
        for ((file, bytes) in files) {
            if (file.length() != bytes && !part(file).renameTo(file)) {
                undo()
                return null
            }
            resumeNote(part(file)).delete()
        }
        // nothing begun of it any more
        serverFile(region.files).delete()
        val older = _installed.value.filter { it.id == region.id && it.built != region.built }
        val stored = region.asInstalled(_installed.value.firstOrNull { it.id == region.id })
        val next = _installed.value.filterNot { it.id == region.id } + stored
        if (!saveManifest(next)) {
            // a region the list doesn't name would be gone with the next start (what the
            // region on the phone uses stays: it is still the region)
            undo()
            return null
        }
        files.forEach { (file, _) -> regionIndex(part(file)).renameTo(regionIndex(file)) }
        _installed.value = next
        older.forEach { deleteFiles(it) }
        older.isNotEmpty()
    }

    /**
     * Makes room for `bytes`: Android clears caches of other apps for it if it has to (counting
     * on room that is only there once cleared would end in a full storage halfway). False if
     * there is not that much. Where Android can't say, the plain free space. (Also for the areas
     * around routes, on the same storage.)
     */
    @SuppressLint("UsableSpace")
    fun reserve(bytes: Long): Boolean {
        // which storage the folder is on: where Android can't say, the plain free space
        val storage = context.getSystemService(StorageManager::class.java)
        val uuid = try {
            storage.getUuidForPath(dir)
        } catch (_: Exception) {
            return dir.usableSpace >= bytes
        }
        return try {
            if (storage.getAllocatableBytes(uuid) < bytes) false
            else {
                storage.allocateBytes(uuid, bytes)
                true
            }
        } catch (_: java.io.IOException) {
            // Android could not make that much room
            false
        } catch (_: Exception) {
            dir.usableSpace >= bytes
        }
    }

    suspend fun rename(id: String, name: String): Boolean = withContext(io) {
        list.withLock {
            val next = _installed.value.map { if (it.id == id) it.copy(localName = name.trim()) else it }
            if (!saveManifest(next)) return@withLock false
            _installed.value = next
            true
        }
    }

    /** Stops the download; what arrived stays, to go on from later. */
    fun cancel() = stop(null)

    fun removeQueued(id: String) {
        if (waiting.remove(id) != null) publishQueue()
    }

    fun cancelAll() {
        waiting.clear()
        publishQueue()
        cancel()
    }

    /** The default network or the user's preference changed, possibly mid-file. */
    fun checkDownloadNetwork() {
        val current = _download.value ?: return
        val required = downloadContext()
        val active = synchronized(decision) { transferringOn }
        // The daily check tries again by itself: only a tapped download says why it stopped.
        fun stopFor(problem: OfflineDownload.Problem) = stop(if (current.automatic) null else current.copy(problem = problem))
        if (required == null) {
            if (current.problem == null) stopFor(OfflineDownload.Problem.WIFI_REQUIRED)
        } else if (current.problem == null && required is DownloadNetwork && active != null && active != required) {
            // Retry on a socket bound to the required network, even if Wi-Fi is already available.
            stopFor(OfflineDownload.Problem.FAILED)
        } else if (current.problem == OfflineDownload.Problem.WIFI_REQUIRED) {
            // The ordinary "Tap Download to go on" now applies. Never restart without a tap.
            _download.value = current.copy(problem = OfflineDownload.Problem.FAILED)
        }
    }

    private fun stop(result: OfflineDownload?) {
        _download.value?.region?.id?.let(::wish)
        val stopped = synchronized(decision) {
            // both files are there and are becoming the region this moment: too late to stop
            if (committing) return
            val previous = job
            job = null
            previous?.cancel()
            previous
        }
        if (result == null) advance(download.value?.problem) else _download.value = result.copy(queued = queued())
        scope.launch(io) {
            stopped?.join()
            noteBegun()
        }
    }

    /**
     * Throws away what was begun of a download of a region (`elsewhere`: what was begun from
     * another server than the one set now; else what was begun from this one). The region
     * itself, if it is there, stays.
     */
    fun discard(id: String, elsewhere: Boolean = false) {
        if (!isRegionId(id)) return
        if (!elsewhere) removeQueued(id)
        val stopped = if (!elsewhere && _download.value?.region?.id == id) job.also { cancel() } else null
        if (!elsewhere) wish(id)
        // whose parts these are, as the row tapped said: of the server set at the tap; another
        // server's row its files as they are now (a list read meanwhile may note them as this
        // server's, the same server under another address: still the ones thrown away)
        val server = serverOf()
        val shown = if (elsewhere) partsOf(id).filter { (serverOfPart(it) ?: server) != server }.map { it.name }.toSet() else null
        scope.launch(io) {
            stopped?.join()
            val parts = partsOf(id).filter { if (shown != null) it.name in shown else (serverOfPart(it) ?: server) == server }
            if (elsewhere || _download.value?.region?.id != id) deleteParts(parts)
            noteBegun()
        }
    }

    /**
     * Removes a region: its files, and what was begun of a download of it. Returns the work on
     * the files, which goes on another thread (a test waits for it); null for an id that is no
     * region's.
     */
    fun delete(id: String): Job? {
        if (!isRegionId(id)) return null
        wish(id)
        removeQueued(id)
        val stopped = if (_download.value?.region?.id == id) job.also { cancel() } else null
        // (what was begun of it from another server has its own row, and stays)
        val server = serverOf()
        return scope.launch(io) {
            // a download of it that was just stopped: not one to finish beside the deletion
            stopped?.join()
            val gone = list.withLock {
                val gone = _installed.value.filter { it.id == id }
                if (gone.isNotEmpty()) {
                    val left = _installed.value - gone.toSet()
                    // a list that could not be written names files that are gone: left out
                    // when it is read
                    saveManifest(left)
                    _installed.value = left
                    gone.forEach { deleteFiles(it) }
                }
                gone
            }
            if (gone.isNotEmpty()) onRemoved()
            if (_download.value?.region?.id != id) deleteParts(partsOf(id).filter { (serverOfPart(it) ?: server) == server })
            noteBegun()
        }
    }

    /**
     * A region's search index is damaged (it can't be read): away with it, the region keeps
     * its map and routes and offers "Update", which downloads the index again.
     */
    fun dropSearch(region: OfflineRegion) {
        scope.launch(io) {
            list.withLock {
                val held = _installed.value.firstOrNull { it.id == region.id && it.built == region.built && it.searchBytes > 0 } ?: return@withLock
                val next = _installed.value.map { if (it === held) it.copy(searchBytes = 0) else it }
                // a list that could not be written: the next start finds the file missing, and
                // leaves the index out the same way
                saveManifest(next)
                _installed.value = next
                searchFile(held).delete()
            }
            onRemoved()
        }
    }

    private fun deleteFiles(region: OfflineRegion) {
        regionIndex(mapFile(region)).delete()
        regionIndex(routingFile(region)).delete()
        mapFile(region).delete()
        poisFile(region).delete()
        routingFile(region).delete()
        searchFile(region).delete()
    }

    private companion object {
        /** The endings of a region's files. */
        val REGION_FILE = listOf(".pmtiles", ".routing.tar", ".search.sqlite", ".pmtiles.parts", ".routing.tar.parts")

        /** Room to leave on the storage beside a region. */
        const val SPARE_BYTES = 200L * 1024 * 1024
    }
}

internal fun NetworkCapabilities?.unmeteredWifi(): Boolean =
    this != null && hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
        !hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) && hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)

/**
 * Whether the phone has a connection that reaches the internet, as Android sees it. `fixed`: a
 * test's answer, whatever the device it runs on is connected to.
 */
class Connectivity(context: Context, fixed: Boolean? = null) {
    private val _online = MutableStateFlow(fixed ?: true)
    val online: StateFlow<Boolean> = _online.asStateFlow()
    private val _unmeteredWifi = MutableStateFlow<Network?>(null)
    val unmeteredWifi: StateFlow<Network?> = _unmeteredWifi.asStateFlow()

    private val manager: ConnectivityManager? = context.getSystemService(ConnectivityManager::class.java)
    private val fixedUnmetered = fixed
    private val _unmetered = MutableStateFlow(unmetered())
    val unmeteredNetwork = _unmetered.asStateFlow()

    /** Pin only to the current default (including a VPN), never look for a way around it. */
    fun wifiDownload(): CoroutineContext? {
        if (fixedUnmetered == true) return EmptyCoroutineContext
        val manager = manager ?: return null
        val network = unmeteredWifi.value ?: return null
        return runCatching {
            if (manager.activeNetwork == network && manager.getNetworkCapabilities(network).unmeteredWifi()) DownloadNetwork(network) else null
        }.getOrNull()
    }

    /**
     * Whether the connection now costs nothing per byte (Wi-Fi, not a phone's hotspot): Android's
     * "not metered". A test's fixed answer: as it says for the connection.
     */
    fun unmetered(): Boolean = fixedUnmetered ?: runCatching {
        manager?.getNetworkCapabilities(manager.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true
    }.getOrDefault(false)

    /** A ride can add tens of KB to a tab's time. Stick to the small reply if in doubt. */
    internal fun allowsFullRide(): Boolean = fixedUnmetered ?: runCatching {
        val network = manager?.getNetworkCapabilities(manager.activeNetwork) ?: return false
        network.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) &&
            network.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
            network.linkDownstreamBandwidthKbps >= 10_000 &&
            manager.restrictBackgroundStatus == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED
    }.getOrDefault(false)

    init {
        if (fixed == null) runCatching {
            val active = manager?.activeNetwork
            val now = manager?.getNetworkCapabilities(active)
            _online.value = now?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
            _unmeteredWifi.value = active.takeIf { now.unmeteredWifi() }
            manager?.registerDefaultNetworkCallback(
                object : ConnectivityManager.NetworkCallback() {
                    override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                        _unmeteredWifi.value = network.takeIf { capabilities.unmeteredWifi() }
                        _unmetered.value = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
                        _online.value = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    }

                    override fun onLost(network: Network) {
                        _unmeteredWifi.value = null
                        _unmetered.value = false
                        _online.value = false
                    }
                },
            )
        }.onFailure { _unmeteredWifi.value = null }
    }
}

/**
 * Valhalla on the phone: routes from a region's routing tiles, asked and answered in the JSON
 * of Valhalla's HTTP API (the app's `Router` reads the same answers from the server). No live
 * traffic here, and nothing leaves the phone.
 */
class OfflineEngine(private val context: Context) : RouteEngine {
    private var actor: Valhalla? = null
    private var loaded: String? = null
    private var tilesFile: File? = null

    private fun actorFor(tiles: File): Valhalla {
        val key = "${tiles.path}|${tiles.length()}|${tiles.lastModified()}"
        actor?.takeIf { loaded == key }?.let { return it }
        runCatching { actor?.close() }
        actor = null
        val home = File(context.filesDir, "valhalla").apply { mkdirs() }
        val config = File(home, "valhalla.json")
        // JSON strings: a path has no quotes or backslashes on Android, but nothing here relies on it
        fun quoted(path: String) = path.replace("\\", "\\\\").replace("\"", "\\\"")
        config.writeText(
            context.assets.open("valhalla-offline.json").bufferedReader().use { it.readText() }
                .replace("@TILE_EXTRACT@", quoted(tiles.path))
                .replace("@TILE_DIR@", quoted(File(home, "none").path)),
        )
        return Valhalla(config.path).also {
            actor = it
            loaded = key
            tilesFile = tiles
        }
    }

    /** One request at a time: the engine holds one graph in memory. */
    @Synchronized
    override fun answer(tiles: File, path: String, body: String): HttpResponse = try {
        val engine = actorFor(tiles)
        val json = when (path.substringAfterLast('/')) {
            "route" -> engine.routeRaw(body)
            "trace_route" -> engine.traceRouteRaw(body)
            "trace_attributes" -> engine.traceAttributesRaw(body)
            else -> return HttpResponse(404, """{"error":"not available offline"}""")
        }
        // Valhalla's errors come as JSON with a code, like the server's with a 400
        HttpResponse(if (json.contains("\"error_code\"") && !json.contains("\"trip\"")) 400 else 200, json)
    } catch (e: Exception) {
        Log.w("OpenWebMap", "offline routing failed", e)
        HttpResponse(400, """{"error":"offline routing failed","error_code":0}""")
    }

    /** Lets go of the routing tiles if their file was deleted meanwhile (a region removed). */
    @Synchronized
    fun closeIfGone() {
        val file = tilesFile ?: return
        if (file.isFile) return
        runCatching { actor?.close() }
        actor = null
        loaded = null
        tilesFile = null
    }
}
