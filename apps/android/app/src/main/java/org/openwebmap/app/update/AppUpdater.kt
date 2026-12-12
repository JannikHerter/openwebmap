package org.openwebmap.app.update

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.FileProvider
import androidx.core.content.edit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.openwebmap.app.BuildConfig
import org.openwebmap.app.MainActivity
import org.openwebmap.app.R
import org.openwebmap.app.core.update.Release
import org.openwebmap.app.core.update.apkUrlOk
import org.openwebmap.app.core.update.checkDue
import org.openwebmap.app.core.update.isNewer
import org.openwebmap.app.core.update.parseRelease
import org.openwebmap.app.data.Settings
import java.io.File
import java.util.concurrent.TimeUnit

/** The notification's tap: download the update and open the installer (MainActivity). */
const val ACTION_UPDATE = "org.openwebmap.app.action.UPDATE"

/** Where an update stands, for the settings. */
sealed interface UpdateState {
    val release: Release

    /** A newer version is out. */
    data class Available(override val release: Release) : UpdateState

    /** Its APK is on its way: `percent` of it, or null while the size is unknown. */
    data class Downloading(override val release: Release, val percent: Int?) : UpdateState

    /** Downloaded: the installer can open it. */
    data class Ready(override val release: Release) : UpdateState
}

/**
 * The update check of the APK published on GitHub (docs/android.md#updates). Only in builds
 * made with `-Powm.updater=true` (`BuildConfig.UPDATER`): F-Droid and Google Play update the
 * app themselves, and Google Play doesn't allow an app to install its own updates. Elsewhere
 * every entry point returns at once, and the APK has no permission to install apps.
 *
 * About once a day, when the app comes to the screen, it asks the server the build was made
 * for (not the one the user set: the release belongs to whoever built and signed the APK) for
 * the newest version. A newer one: a notification. Its tap opens the app, which downloads the
 * APK (from GitHub, the user's request) and hands it to Android's installer, which asks the
 * user and updates the app only with an APK signed with the same key as this one.
 */
class AppUpdater(
    private val context: Context,
    private val settings: Settings,
    private val scope: CoroutineScope,
) {
    private val store = context.getSharedPreferences("updates", Context.MODE_PRIVATE)
    private val dir = File(context.cacheDir, "updates")
    private val client by lazy {
        // no redirect from https to plain http and back (the app allows cleartext for home servers)
        OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
            .followSslRedirects(false).build()
    }

    private val _state = MutableStateFlow<UpdateState?>(null)
    val state: StateFlow<UpdateState?> = _state.asStateFlow()

    /** The app is on the screen: only then may the installer be opened without a tap. */
    var visible = false

    private var checking = false

    init {
        if (BuildConfig.UPDATER) {
            // a version found before, not yet installed; anything else in the folder is from
            // an update that is installed now (or was given up)
            val offered = store.getString("offered", null)?.let { parseRelease(it, BuildConfig.DEBUG) }?.takeIf { isNewer(it.version, BuildConfig.VERSION_NAME) }
            _state.value = offered?.let { if (apk(it).isFile) UpdateState.Ready(it) else UpdateState.Available(it) }
            dir.listFiles()?.filter { offered == null || it != apk(offered) }?.forEach { it.delete() }
        }
    }

    /** The settings' switch, for this build; false without an update check. */
    val available: Boolean get() = BuildConfig.UPDATER

    /** The app came to the screen: ask the server if the last check is a day ago. */
    fun checkIfDue(now: Long = System.currentTimeMillis()) {
        if (!BuildConfig.UPDATER || !settings.prefs.value.updateCheck || checking) return
        if (!checkDue(store.getLong("checkedAt", 0), now)) return
        val server = BuildConfig.DEFAULT_SERVER_URL.trimEnd('/')
        if (server.isEmpty()) return
        checking = true
        scope.launch {
            val release = withContext(Dispatchers.IO) {
                runCatching {
                    client.newCall(Request.Builder().url("$server/api/places/v1/android/release").build()).execute().use { res ->
                        // 404: no release known; anything else: asked again tomorrow too
                        if (res.isSuccessful) res.body?.string()?.let { parseRelease(it, BuildConfig.DEBUG) } else null
                    }
                }.onFailure { Log.i("OpenWebMap", "update check: ${it.message}") }
            }
            checking = false
            // no connection: asked again the next time the app comes to the screen; switched
            // off meanwhile: nothing offered
            if (release.isFailure || !settings.prefs.value.updateCheck) return@launch
            store.edit { putLong("checkedAt", now) }
            val found = release.getOrNull()?.takeIf { isNewer(it.version, BuildConfig.VERSION_NAME) } ?: return@launch
            if (_state.value?.release == found) return@launch
            store.edit { putString("offered", kotlinx.serialization.json.Json.encodeToString(Release.serializer(), found)) }
            _state.value = UpdateState.Available(found)
            notifyAvailable(found)
        }
    }

    /** The switch in the settings. Off: no more checks, and no offer shown. */
    fun setEnabled(on: Boolean) {
        settings.update { it.copy(updateCheck = on) }
        if (!on) {
            notifications().cancel(NOTIFICATION_ID)
            if (_state.value !is UpdateState.Downloading) _state.value = null
            store.edit { remove("offered"); remove("checkedAt") }
        }
    }

    /**
     * The notification's tap (or the settings' button): download the APK, then open the
     * installer. A download already done opens the installer at once.
     */
    fun update() {
        if (!BuildConfig.UPDATER) return
        when (val s = _state.value) {
            is UpdateState.Available -> download(s.release)
            is UpdateState.Ready -> if (apk(s.release).isFile) install(s.release) else download(s.release)
            is UpdateState.Downloading, null -> Unit
        }
    }

    private fun apk(release: Release) = File(dir, "OpenWebMap-${release.version}.apk")

    /**
     * The notification's tap, not another app: MainActivity is exported, so anyone can send it
     * ACTION_UPDATE. The notification's intent carries this app's own secret.
     */
    fun isOwnTap(intent: Intent): Boolean =
        intent.getStringExtra(EXTRA_TOKEN)?.let { it == token } == true

    private val token: String by lazy {
        store.getString("token", null) ?: java.util.UUID.randomUUID().toString().also { store.edit { putString("token", it) } }
    }

    private fun download(release: Release) {
        _state.value = UpdateState.Downloading(release, null)
        showProgress(release, null)
        scope.launch {
            val ok = withContext(Dispatchers.IO) {
                runCatching {
                    dir.mkdirs()
                    val part = File(dir, "OpenWebMap-${release.version}.apk.part")
                    // GitHub sends the file from another host: a redirect (https only)
                    client.newCall(Request.Builder().url(release.url).build()).execute().use { res ->
                        val body = res.body
                        if (!res.isSuccessful || body == null || !apkUrlOk(res.request.url.toString(), BuildConfig.DEBUG)) error("HTTP ${res.code}")
                        val total = body.contentLength()
                        var done = 0L
                        var shown = -1
                        body.byteStream().use { input ->
                            part.outputStream().use { out ->
                                val buffer = ByteArray(64 * 1024)
                                while (true) {
                                    val n = input.read(buffer)
                                    if (n < 0) break
                                    out.write(buffer, 0, n)
                                    done += n
                                    val percent = if (total > 0) (done * 100 / total).toInt() else null
                                    if (percent != null && percent != shown) {
                                        shown = percent
                                        _state.value = UpdateState.Downloading(release, percent)
                                        showProgress(release, percent)
                                    }
                                }
                            }
                        }
                        if (total > 0 && done != total) error("cut off at $done of $total bytes")
                    }
                    if (!part.renameTo(apk(release))) error("could not keep the download")
                }.onFailure { Log.w("OpenWebMap", "update download: ${it.message}") }.isSuccess
            }
            if (!ok) {
                _state.value = UpdateState.Available(release)
                notify(release, R.string.updateFailed, R.string.updateTryAgain, openApp(release))
                return@launch
            }
            _state.value = UpdateState.Ready(release)
            // on the screen: the installer at once; otherwise a tap on the notification opens it
            if (visible) install(release) else notify(release, R.string.updateReady, R.string.updateReadyText, installPending(release))
        }
    }

    private fun installIntent(release: Release): Intent {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", apk(release))
        return Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    /**
     * Android's installer: it asks first (and the first time, whether OpenWebMap may install
     * apps at all, in the system settings), and refuses an APK not signed with our key.
     */
    private fun install(release: Release) {
        notifications().cancel(NOTIFICATION_ID)
        runCatching { context.startActivity(installIntent(release)) }
            .onFailure {
                Log.w("OpenWebMap", "installer: ${it.message}")
                notify(release, R.string.updateReady, R.string.updateReadyText, installPending(release))
            }
    }

    private fun installPending(release: Release): PendingIntent =
        PendingIntent.getActivity(context, 21, installIntent(release), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun openApp(release: Release): PendingIntent = PendingIntent.getActivity(
        context, 20,
        Intent(context, MainActivity::class.java).setAction(ACTION_UPDATE).putExtra(EXTRA_TOKEN, token)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun notifyAvailable(release: Release) =
        notify(release, R.string.updateAvailable, R.string.updateAvailableText, openApp(release))

    private fun notifications() = context.getSystemService(NotificationManager::class.java)

    private fun builder(): NotificationCompat.Builder {
        notifications().createNotificationChannel(
            // not LOW: Android files those under "Silent", without an icon in the status bar,
            // where an update once a few weeks is easily missed. The progress stays silent.
            NotificationChannel(CHANNEL, context.getString(R.string.channelUpdates), NotificationManager.IMPORTANCE_DEFAULT)
                .apply { setShowBadge(false) },
        )
        return NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_download)
    }

    private fun notify(release: Release, title: Int, text: Int, tap: PendingIntent) {
        val notification = builder()
            .setContentTitle(context.getString(title, release.version))
            .setContentText(context.getString(text))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .build()
        // without the notification permission this shows nothing: the settings offer it too
        runCatching { notifications().notify(NOTIFICATION_ID, notification) }
    }

    private fun showProgress(release: Release, percent: Int?) {
        val notification = builder()
            .setContentTitle(context.getString(R.string.updateDownloading, release.version))
            .setProgress(100, percent ?: 0, percent == null)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .build()
        runCatching { notifications().notify(NOTIFICATION_ID, notification) }
    }

    private companion object {
        const val CHANNEL = "updates"
        const val EXTRA_TOKEN = "org.openwebmap.app.extra.UPDATE_TOKEN"
        const val NOTIFICATION_ID = 30
    }
}
