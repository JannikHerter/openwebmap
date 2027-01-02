package org.openwebmap.app.offline

import android.app.Notification
import android.app.NotificationManager
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.Intent
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CompletableDeferred
import org.junit.After
import org.junit.Assert.assertNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.AppContainer
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.car.FakeLocation
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.data.OfflineDownload
import org.openwebmap.app.data.Settings
import org.openwebmap.app.testing.FakeHttp
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.shadows.ShadowPausedLooper
import java.io.File
import java.util.concurrent.TimeUnit

/** The service that keeps a region's download going while the app is in the background. */
@RunWith(RobolectricTestRunner::class)
class OfflineDownloadServiceTest {
    private val app: OwmApp get() = ApplicationProvider.getApplicationContext()
    private val koeln = OfflineRegion("koeln", "Köln", listOf(6.8, 50.85, 7.1, 51.05), mapBytes = 5, routingBytes = 7, built = "20261128T130623Z")
    private val manager get() = app.getSystemService(NotificationManager::class.java)

    /** The server of the region's files: each arrives once `arrive` is completed (false: it fails). */
    private class Server : Http by FakeHttp(), FileDownloads {
        val arrive = CompletableDeferred<Boolean>()

        override suspend fun download(path: String, to: File, bytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean {
            onProgress(0)
            if (!arrive.await()) return false
            to.writeBytes(ByteArray(bytes.toInt()))
            onProgress(bytes)
            return true
        }

        override suspend fun downloadPacked(path: String, to: File, bytes: Long, packedBytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean =
            download(path, to, bytes, server, onProgress)
    }

    private val server = Server()
    private fun container(wifi: Boolean) = AppContainer(
        app, server, FakeLocation(at = null), onlineOverride = wifi,
        offlineDirOverride = File(app.cacheDir, "offline-service-test").apply { mkdirs() },
    ).also { app.containerOverride = it }
    private var container = container(wifi = true)

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /**
     * The service has said how the download went and stopped itself. The download ends on
     * another thread, and its state shows that a moment before the service is told: so this runs
     * what is posted to the main thread, as it comes, until the service is done.
     */
    private fun waitForStop(service: ServiceController<OfflineDownloadService>) {
        val main = shadowOf(Looper.getMainLooper()) as ShadowPausedLooper
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        main.idle()
        while (!shadowOf(service.get()).isStoppedBySelf) {
            assertTrue("the service didn't stop", System.nanoTime() < end)
            main.poll(10_000)
            main.idle()
        }
    }

    /** The download begins (as a tap does): the service it asks for is started. */
    private fun begin() = run {
        container.offline.start(koeln)
        idle()
        val started = shadowOf(app).nextStartedService
        assertEquals(OfflineDownloadService::class.java.name, started.component?.className)
        Robolectric.buildService(OfflineDownloadService::class.java, started).create().startCommand(0, 1).also { idle() }
    }

    private fun shown(): Notification = manager.activeNotifications.single().notification
    private fun Notification.title() = extras.getCharSequence(Notification.EXTRA_TITLE).toString()
    private fun Notification.text() = extras.getCharSequence(Notification.EXTRA_TEXT).toString()
    private val Notification.ongoing get() = flags and Notification.FLAG_ONGOING_EVENT != 0

    @After
    fun tearDown() {
        app.containerOverride = null
    }

    @Test
    @Suppress("DEPRECATION") // JobInfo's network type is also readable on API 26.
    fun `only installed regions with consent for this server have a scheduled update`() {
        val scheduler = app.getSystemService(JobScheduler::class.java)
        fun scheduled() = scheduler.allPendingJobs.filter { it.service.className == RegionUpdateJob::class.java.name }
        val settings = container.settings
        assertTrue(!settings.prefs.value.autoUpdateRegions)
        settings.update { it.copy(autoUpdateRegions = true) }
        idle()
        assertTrue(scheduled().isEmpty())
        assertTrue(Settings(app).prefs.value.autoUpdateRegions)
        val service = begin()
        server.arrive.complete(true)
        waitForStop(service)
        val job = scheduled().single()
        assertTrue(job.isPeriodic && job.isPersisted && job.isRequireCharging && job.isRequireStorageNotLow)
        assertEquals(JobInfo.NETWORK_TYPE_UNMETERED, job.networkType)
        settings.update { it.copy(offline = true) }
        idle()
        assertTrue(scheduled().isEmpty())
        settings.update { it.copy(offline = false) }
        idle()
        assertEquals(1, scheduled().size)
        settings.update { it.copy(serverUrl = "https://another.example") }
        idle()
        assertTrue(scheduled().isEmpty())
        assertTrue(!Settings(app).prefs.value.autoUpdateRegions)
    }

    @Test
    fun `shows the download's progress while it runs, and says when it arrived`() {
        val service = begin()
        val progress = shown()
        assertEquals("Köln", progress.title())
        assertTrue(progress.ongoing)
        assertEquals("Stop", progress.actions.single().title.toString())

        server.arrive.complete(true)
        waitForStop(service)
        assertEquals(listOf(koeln), container.offline.installed.value)
        val done = shown()
        assertEquals("Köln", done.title())
        assertEquals("Downloaded: ready for use without a connection.", done.text())
        assertTrue(!done.ongoing)
    }

    @Test
    fun `the same foreground service moves to the next region on skip and Stop all clears the queue`() {
        val service = begin()
        val next = koeln.copy(id = "bonn", name = "Bonn")
        container.offline.start(next)
        idle()
        assertEquals(app.getString(R.string.offlineStopAll), shown().actions.single().title.toString())
        container.offline.cancel()
        idle()
        assertEquals("Bonn", shown().title())
        assertTrue(!shadowOf(service.get()).isStoppedBySelf)
        container.offline.start(koeln)
        idle()
        service.get().onStartCommand(Intent(app, OfflineDownloadService::class.java).setAction(ACTION_STOP_DOWNLOAD), 0, 2)
        idle()
        assertNull(container.offline.download.value)
        assertTrue(shadowOf(service.get()).isStoppedBySelf)
        server.arrive.complete(true)
    }

    @Test
    fun `enabling Wi-Fi only stops an active transfer and explains why`() {
        container = container(wifi = false)
        container.settings.update { it.copy(regionWifiOnly = false) }
        val service = begin()
        container.settings.update { it.copy(regionWifiOnly = true) }
        idle()
        assertEquals(OfflineDownload.Problem.WIFI_REQUIRED, container.offline.download.value?.problem)
        assertEquals(app.getString(R.string.offlineWifiRequired), shown().text())
        assertTrue(shadowOf(service.get()).isStoppedBySelf)
        container.settings.update { it.copy(regionWifiOnly = false) }
        idle()
        assertEquals(OfflineDownload.Problem.FAILED, container.offline.download.value?.problem)
    }

    @Test
    fun `says when the download failed`() {
        val service = begin()
        server.arrive.complete(false)
        waitForStop(service)
        assertEquals("The download stopped. Tap Download to go on.", shown().text())
        assertTrue(!shown().ongoing)
    }

    @Test
    fun `its Stop stops the download, and nothing more is shown`() {
        val service = begin()
        service.get().onStartCommand(Intent(app, OfflineDownloadService::class.java).setAction(ACTION_STOP_DOWNLOAD), 0, 2)
        idle()
        assertEquals(null, container.offline.download.value)
        assertEquals(0, manager.activeNotifications.size)
        assertTrue(shadowOf(service.get()).isStoppedBySelf)
        server.arrive.complete(true)
    }
}
