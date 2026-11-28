package org.openwebmap.app.data

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.storage.StorageManager
import android.util.Log
import com.valhalla.valhalla.Valhalla
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.RouteEngine
import org.openwebmap.app.core.offline.encodeRegions
import org.openwebmap.app.core.offline.isBuildStamp
import org.openwebmap.app.core.offline.isRegionId
import org.openwebmap.app.core.offline.parseRegions
import java.io.File

/** A region on its way to the phone. */
data class OfflineDownload(
    val region: OfflineRegion,
    val doneBytes: Long = 0,
    /** Why it stopped, if it did. */
    val problem: Problem? = null,
) {
    enum class Problem { FAILED, NO_SPACE }
}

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
    private val dir: File = File(context.getExternalFilesDir(null) ?: context.filesDir, "offline"),
) {
    init {
        dir.mkdirs()
    }

    private val manifest = File(dir, "installed.json")
    private val _installed = MutableStateFlow(readManifest())

    /** Complete regions: both files are there. */
    val installed: StateFlow<List<OfflineRegion>> = _installed.asStateFlow()

    private val _download = MutableStateFlow<OfflineDownload?>(null)
    val download: StateFlow<OfflineDownload?> = _download.asStateFlow()

    /** The download that runs, or the stopped one that may still be closing its file. */
    private var job: Job? = null

    fun mapFile(region: OfflineRegion) = File(dir, "${region.files}.pmtiles")
    fun routingFile(region: OfflineRegion) = File(dir, "${region.files}.routing.tar")
    private fun part(file: File) = File(file.path + ".part")

    private fun readManifest(): List<OfflineRegion> {
        val listed = runCatching { parseRegions(manifest.readText()) }.getOrDefault(emptyList())
        // only what is really there (the user may have cleared the folder)
        return listed.filter { mapFile(it).length() == it.mapBytes && routingFile(it).length() == it.routingBytes }
    }

    private fun writeManifest(regions: List<OfflineRegion>) {
        runCatching { manifest.writeText(encodeRegions(regions)) }
        _installed.value = regions
    }

    /** What the server offers; null when it can't be asked (offline, or a server without regions). */
    suspend fun available(): List<OfflineRegion>? {
        val res = try {
            http.get("/tiles/offline/regions.json")
        } catch (_: ApiException) {
            return null
        }
        return if (res.ok) parseRegions(res.body) else null
    }

    /** Downloads a region (or goes on with one that was cut off). One at a time. */
    fun start(region: OfflineRegion) {
        val downloads = files ?: return
        if (job?.isActive == true || !isRegionId(region.id) || !isBuildStamp(region.built)) return
        val stopped = job
        _download.value = OfflineDownload(region)
        val mine = scope.launch(start = CoroutineStart.LAZY) {
            val me = coroutineContext[Job]
            // only the download that is the current one speaks on the screen
            fun say(state: (OfflineDownload?) -> OfflineDownload?) {
                if (job === me) _download.update(state)
            }
            fun stop(done: Long, problem: OfflineDownload.Problem) = say { OfflineDownload(region, done, problem) }
            // a download that was stopped a moment ago has closed its file by then
            stopped?.join()
            val parts = listOf(
                Triple("/tiles/offline/${region.files}.pmtiles", mapFile(region), region.mapBytes),
                Triple("/tiles/offline/${region.files}.routing.tar", routingFile(region), region.routingBytes),
            )
            // what was begun of another build of this region is of no use any more
            val mineNames = parts.map { part(it.second).name }
            dir.listFiles()?.filter { it.name.startsWith("${region.id}.") && it.name.endsWith(".part") && it.name !in mineNames }?.forEach { it.delete() }
            for ((_, file, bytes) in parts) if (part(file).length() > bytes) part(file).delete()
            val missing = parts.sumOf { (_, file, bytes) -> if (file.length() == bytes) 0L else bytes - part(file).length() }
            val had = region.bytes - missing
            if (freeBytes() < missing + SPARE_BYTES) return@launch stop(had, OfflineDownload.Problem.NO_SPACE)
            var before = 0L
            for ((path, file, bytes) in parts) {
                val part = part(file)
                if (file.length() != bytes && part.length() < bytes) {
                    val base = before
                    val ok = downloads.download(path, part) { done -> say { it?.copy(doneBytes = base + done) } }
                    if (!ok || part.length() != bytes) {
                        // a file of another size than its list says is not one to keep
                        if (ok) part.delete()
                        return@launch stop(before + part.length(), OfflineDownload.Problem.FAILED)
                    }
                }
                before += bytes
            }
            // both are complete: only now they become the region (and replace an older build)
            for ((_, file, bytes) in parts) {
                if (file.length() != bytes && !part(file).renameTo(file)) return@launch stop(0, OfflineDownload.Problem.FAILED)
            }
            val older = _installed.value.filter { it.id == region.id && it.built != region.built }
            writeManifest(_installed.value.filterNot { it.id == region.id } + region)
            older.forEach { deleteFiles(it) }
            say { null }
        }
        job = mine
        mine.start()
    }

    /**
     * What the storage can still take, counting what Android would clear for us (caches); the
     * plain free space where Android can't say.
     */
    @SuppressLint("UsableSpace")
    private fun freeBytes(): Long = runCatching {
        val storage = context.getSystemService(StorageManager::class.java)
        storage.getAllocatableBytes(storage.getUuidForPath(dir))
    }.getOrElse { dir.usableSpace }

    /** Stops the download; what arrived stays, to go on from later. */
    fun cancel() {
        // `job` stays: the next download waits until this one has let go of its file
        job?.cancel()
        _download.value = null
    }

    fun delete(id: String) {
        if (!isRegionId(id)) return
        if (_download.value?.region?.id == id) cancel()
        val gone = _installed.value.filter { it.id == id }
        writeManifest(_installed.value.filterNot { it.id == id })
        gone.forEach { deleteFiles(it) }
        // … and what was begun of it; a download that is still closing its file goes first
        val stopped = job
        scope.launch {
            stopped?.takeIf { !it.isActive }?.join()
            if (_download.value?.region?.id != id) {
                dir.listFiles()?.filter { it.name.startsWith("$id.") && it.name.endsWith(".part") }?.forEach { it.delete() }
            }
        }
    }

    private fun deleteFiles(region: OfflineRegion) {
        mapFile(region).delete()
        routingFile(region).delete()
    }

    private companion object {
        /** Room to leave on the storage beside a region. */
        const val SPARE_BYTES = 200L * 1024 * 1024
    }
}

/**
 * Whether the phone has a connection that reaches the internet, as Android sees it. `fixed`: a
 * test's answer, whatever the device it runs on is connected to.
 */
class Connectivity(context: Context, fixed: Boolean? = null) {
    private val _online = MutableStateFlow(fixed ?: true)
    val online: StateFlow<Boolean> = _online.asStateFlow()

    init {
        val manager = context.getSystemService(ConnectivityManager::class.java)
        if (fixed == null) runCatching {
            val now = manager?.getNetworkCapabilities(manager.activeNetwork)
            _online.value = now?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
            manager?.registerDefaultNetworkCallback(
                object : ConnectivityManager.NetworkCallback() {
                    override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                        _online.value = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    }

                    override fun onLost(network: Network) {
                        _online.value = false
                    }
                },
            )
        }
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
