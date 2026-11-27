package org.openwebmap.app.nav

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import org.openwebmap.app.MainActivity
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.text.formatDistance
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withOneLanguage
import org.openwebmap.app.ui.maneuverIcon
import java.util.Locale

private const val CHANNEL = "navigation"
private const val NOTIFICATION_ID = 1
const val ACTION_STOP_NAVIGATION = "org.openwebmap.app.STOP_NAVIGATION"

/**
 * Keeps navigation running (position, spoken directions) while the app isn't on the screen,
 * and shows the next turn in the notification. Runs only between "Start" and "End".
 */
class NavigationService : LifecycleService() {
    override fun onCreate() {
        super.onCreate()
        val app = application as OwmApp
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channelNavigation), NotificationManager.IMPORTANCE_LOW)
                .apply { setShowBadge(false) },
        )
        lifecycleScope.launch {
            app.container.navigation.state.collect { state ->
                if (state == null) {
                    stopSelf()
                } else {
                    getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification(state))
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        val app = application as OwmApp
        if (intent?.action == ACTION_STOP_NAVIGATION) {
            app.container.navigation.stop()
            stopSelf()
            return START_NOT_STICKY
        }
        val state = app.container.navigation.state.value
        if (state == null) {
            // started again by the system after the process was killed: the trip is gone
            stopSelf()
            return START_NOT_STICKY
        }
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification(state),
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0,
            )
        } catch (_: RuntimeException) {
            // no location access (a simulated drive without it), or not allowed right now:
            // navigation goes on while the app is visible
            stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun notification(state: NavState): Notification {
        val app = application as OwmApp
        val strings = app.container.strings
        val locale = Locale.forLanguageTag(strings.locale)
        val progress = state.progress
        val next = progress?.next
        val title = when {
            state.arrived -> getString(R.string.arrived)
            state.status != RouteStatus.READY -> getString(R.string.rerouting)
            next != null -> "${formatDistance(progress.distanceToNextM, locale)} · " +
                tidyInstruction(withOneLanguage(next.instruction, next.streetNames, strings.language), strings.language)
            else -> getString(R.string.navigationRunning)
        }
        val text = progress?.takeUnless { state.arrived }?.let {
            "${formatDuration(it.remainingS, strings)} · ${formatDistance(it.remainingM, locale)}"
        } ?: state.destination?.name
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stop = PendingIntent.getService(
            this, 1,
            Intent(this, NavigationService::class.java).setAction(ACTION_STOP_NAVIGATION),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(if (state.arrived || next == null) R.drawable.ic_navigation else maneuverIcon(next.type))
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, getString(R.string.stopNavigation), stop)
            .build()
    }
}
