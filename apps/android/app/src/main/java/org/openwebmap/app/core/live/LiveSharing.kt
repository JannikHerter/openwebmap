package org.openwebmap.app.core.live

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.lenientJson
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Fix
import java.net.URLEncoder
import java.time.Instant
import javax.crypto.SecretKey
import kotlin.math.roundToLong

/*
 * The one live-location share the phone can run (ADR 0009). A port of the web app's
 * live/session.ts: started for 15 min, 1 h or 4 h, a position at most every 10 s or 25 m (and
 * "still here" every minute when it doesn't move), stopped on the relay with retries until it
 * confirms. Unlike a browser tab it keeps going in the background (the navigation service
 * runs meanwhile), and what it needs to go on or to be stopped is kept across a restart.
 */

private const val API = "/api/places/v1/live"
private const val SEND_EVERY_MS = 10_000L
private const val SEND_AFTER_M = 25.0
private const val STILL_RESEND_MS = 60_000L
private val REVOKE_RETRY_MS = listOf(2_000L, 5_000L, 15_000L, 30_000L, 60_000L)

/** How often a share without a position looks whether location is back. */
private const val LOCATION_CHECK_MS = 15_000L

val LIVE_DURATIONS = listOf(15, 60, 240)

enum class LiveStatus {
    STARTING,
    LIVE,
    NO_LOCATION,

    /** Location is off, the relay hasn't confirmed the deletion yet (it's retried). */
    STOPPING,
    ENDED,
}

data class LiveShareState(val id: String, val url: String, val expiresAt: Long, val status: LiveStatus, val lastSentAt: Long? = null) {
    /** Running (with or without a position): what the service keeps going. */
    val running: Boolean get() = status == LiveStatus.STARTING || status == LiveStatus.LIVE || status == LiveStatus.NO_LOCATION
}

/** `server`: the relay the share was started on, whatever server is set since. */
@Serializable
data class StoredShare(val id: String, val token: String, val key: String, val expiresAt: Long, val server: String)

@Serializable
data class Revocation(val id: String, val token: String, val expiresAt: Long, val server: String)

/** Where the running share and the stops not yet confirmed are kept (the app's preferences). */
interface LiveStore {
    fun load(): StoredShare?
    fun save(share: StoredShare?)
    fun revocations(): List<Revocation>
    fun saveRevocations(list: List<Revocation>)
}

/** No position to share (not allowed, location off, or no fix in time). */
class NoLocationException : Exception("no position")

@Serializable
private data class Created(val id: String, val token: String, val expiresAt: String)

class LiveSharing(
    private val scope: CoroutineScope,
    private val http: Http,
    private val store: LiveStore,
    /** The device's positions while someone listens. */
    private val fixes: Flow<Fix>,
    /** A recent position, waited for a while; null if there is none (not allowed, off, no fix). */
    private val firstFix: suspend () -> Fix?,
    /** Location may be read and is switched on. */
    private val locationOk: () -> Boolean,
    private val serverUrl: () -> String,
    private val nowMs: () -> Long = System::currentTimeMillis,
    /** When a fix was taken (epoch ms). */
    private val fixTimeMs: (Fix) -> Long = { nowMs() },
) {
    private val _state = MutableStateFlow<LiveShareState?>(null)
    val state: StateFlow<LiveShareState?> = _state.asStateFlow()

    private var running: Job? = null
    private var stopCurrent: (() -> Unit)? = null

    /** Bumped by every start and stop: a slower, older start must not take over. */
    private var generation = 0

    private fun stopOnServer(id: String, token: String, expiresAt: Long, server: String): Job {
        store.saveRevocations(pending().filter { it.id != id } + Revocation(id, token, expiresAt, server))
        return scope.launch {
            var attempt = 0
            while (nowMs() < expiresAt) {
                val ok = try {
                    // 404: gone already (expired, or an earlier try got through)
                    http.send("DELETE", "$API/${enc(id)}", bearer = token, server = server).let { it.ok || it.status == 404 }
                } catch (_: ApiException) {
                    false
                }
                if (ok) break
                delay(REVOKE_RETRY_MS[minOf(attempt++, REVOKE_RETRY_MS.lastIndex)])
            }
            store.saveRevocations(pending().filter { it.id != id })
        }
    }

    private fun pending() = store.revocations().filter { it.expiresAt > nowMs() }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    private fun run(stored: StoredShare, key: SecretKey) {
        val (id, token, keyText, expiresAt, server) = stored
        val url = "$server/?live=${enc(id)}#k=$keyText"
        _state.value = LiveShareState(id, url, expiresAt, LiveStatus.STARTING)
        store.save(stored)

        var last: Triple<Double, Double, Long>? = null
        var lastFix: Fix? = null
        var sending = false
        var finished = false

        fun set(change: (LiveShareState) -> LiveShareState) {
            _state.value?.takeIf { it.id == id }?.let { _state.value = change(it) }
        }

        lateinit var job: Job
        fun finish(byUser: Boolean) {
            if (finished) return
            finished = true
            job.cancel()
            // (a later stop() has nothing of this one left to stop)
            if (running === job) {
                running = null
                stopCurrent = null
            }
            // only this share's own state: a newer one may already be running
            if (store.load()?.id == id) store.save(null)
            if (!byUser) {
                set { it.copy(status = LiveStatus.ENDED) }
                return
            }
            set { it.copy(status = LiveStatus.STOPPING) }
            stopOnServer(id, token, expiresAt, server).invokeOnCompletion {
                if (_state.value?.id == id) _state.value = null
            }
        }

        suspend fun send(fix: Fix, force: Boolean) {
            if (finished) return
            lastFix = fix
            val now = nowMs()
            if (sending) return
            val l = last
            if (!force && l != null && now - l.third < SEND_EVERY_MS && distanceM(org.openwebmap.app.core.geo.LngLat(l.second, l.first), fix.lngLat) < SEND_AFTER_M) return
            sending = true
            try {
                val blob = encryptPosition(
                    key,
                    LivePosition(
                        fix.lngLat.lat, fix.lngLat.lon, fix.accuracyM?.roundToLong()?.toDouble(),
                        // a phone lying still gets no new fixes: then the last one, confirmed now
                        if (force) now else fixTimeMs(fix),
                    ),
                )
                val put = http.send("PUT", "$API/${enc(id)}", Json.encodeToString(LiveBlob.serializer(), blob), token, server)
                // an answer for a share that has been stopped meanwhile changes nothing
                if (finished) return
                if (put.status == 404 || put.status == 403) return finish(false)
                if (put.ok) {
                    last = Triple(fix.lngLat.lat, fix.lngLat.lon, now)
                    set { it.copy(status = LiveStatus.LIVE, lastSentAt = now) }
                }
            } catch (_: ApiException) {
                // offline for a moment: the next fix tries again
            } finally {
                sending = false
            }
        }

        job = scope.launch {
            launch { fixes.collect { send(it, force = false) } }
            launch {
                delay((expiresAt - nowMs()).coerceAtLeast(0))
                finish(false)
            }
            // not moving: no new fixes, and the viewer would see "updated 20 min ago" on a live share
            launch {
                while (true) {
                    delay(STILL_RESEND_MS)
                    val f = lastFix
                    if (f != null && (last == null || nowMs() - last!!.third >= STILL_RESEND_MS)) send(f, force = true)
                }
            }
            launch {
                while (true) {
                    delay(LOCATION_CHECK_MS)
                    if (!locationOk()) set { it.copy(status = LiveStatus.NO_LOCATION) }
                }
            }
        }
        val stop = { finish(true) }
        stopCurrent = stop
        running = job
    }

    /** How long the last share that ran was for: "Share again" starts one as long. */
    var lastMinutes = 60
        private set

    /** Starts a share of `minutes`; throws `NoLocationException` or `ApiException`. */
    suspend fun start(minutes: Int) {
        // an ended share's note stays until the new one runs: "Share again" on it shows a failure there
        if (_state.value?.status != LiveStatus.ENDED) stop()
        val mine = ++generation
        // a share with nothing to show helps no one: there must be a position first
        firstFix() ?: throw NoLocationException()
        if (mine != generation) return
        val server = serverUrl()
        val res = http.send("POST", API, """{"minutes":$minutes}""", server = server)
        if (!res.ok) throw ApiException("live share: HTTP ${res.status}")
        val created = runCatching { lenientJson.decodeFromString<Created>(res.body) }.getOrNull() ?: throw ApiException("live share: no answer")
        val expiresAt = runCatching { Instant.parse(created.expiresAt).toEpochMilli() }.getOrNull() ?: throw ApiException("live share: no end")
        val (key, text) = newLiveKey()
        // stopped or started again while this one was being created: end it right away
        if (mine != generation) {
            stopOnServer(created.id, created.token, expiresAt, server)
            return
        }
        lastMinutes = minutes
        run(StoredShare(created.id, created.token, text, expiresAt, server), key)
    }

    fun stop() {
        generation += 1
        val stop = stopCurrent
        stopCurrent = null
        if (stop != null) stop()
        else if (_state.value?.status != LiveStatus.STOPPING) _state.value = null
    }

    /** The share that ran before the app was closed, and stops the relay hasn't confirmed yet. */
    fun resume() {
        for (r in pending()) stopOnServer(r.id, r.token, r.expiresAt, r.server)
        val stored = store.load() ?: return
        if (stored.expiresAt <= nowMs()) return store.save(null)
        val key = importLiveKey(stored.key) ?: return store.save(null)
        if (_state.value == null) run(stored, key)
    }

    /** The ended share's note away (its "ended" is read). */
    fun dismissEnded() {
        if (_state.value?.status == LiveStatus.ENDED) _state.value = null
    }
}
