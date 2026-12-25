package org.openwebmap.app.nav

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Intent
import androidx.car.app.notification.CarAppExtender
import androidx.car.app.notification.CarPendingIntent
import org.openwebmap.app.car.OwmCarAppService
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Matrix
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.graphics.drawable.toBitmap
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.launch
import org.openwebmap.app.MainActivity
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.GpsProblem
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.nav.TripBar
import org.openwebmap.app.core.nav.TurnShown
import org.openwebmap.app.core.nav.tripBar
import org.openwebmap.app.core.text.formatDistance
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withOneLanguage
import org.openwebmap.app.map.NavigationIcon
import org.openwebmap.app.map.vehicleIcon
import org.openwebmap.app.ui.clockTime
import org.openwebmap.app.ui.maneuverIcon
import org.openwebmap.app.ui.routeStatusText
import java.util.Locale

private const val CHANNEL = "navigation"

/**
 * The trip's next turn. Not silent like `CHANNEL` (whose importance can't be raised any more):
 * Android hides silent notifications on the lock screen and in the status bar, where the
 * turn belongs during a trip, as Google Maps shows it. It makes no sound and doesn't vibrate;
 * the spoken directions are the sound.
 */
private const val CHANNEL_TRIP = "trip"

private const val NOTIFICATION_ID = 1
const val ACTION_STOP_NAVIGATION = "org.openwebmap.app.STOP_NAVIGATION"
const val ACTION_STOP_LIVE = "org.openwebmap.app.STOP_LIVE"

/** The user swiped the trip's live update away. */
private const val ACTION_SWIPED = "org.openwebmap.app.SWIPED_TRIP"

/** Android's bar draws the first four points it is given and drops the others. */
private const val STOPS_ON_BAR = 4

/** What the notification shows: compared before posting, so it isn't posted every second. */
private data class Shown(
    val icon: Int,
    val title: String,
    val text: String?,
    val mode: TravelMode? = null,
    val live: Boolean = false,
    /** Beside the icon in the status bar (Android 16+): how far the turn of the icon is. */
    val chip: String? = null,
    /** Moves with every position: no reason of its own to post. */
    val bar: TripBar? = null,
    val vehicle: NavigationIcon? = null,
)

/**
 * Keeps the position coming (and with it navigation and its spoken directions) while the app
 * isn't on the phone's screen, and shows the next turn in its notification. Runs during a
 * trip and while a car screen is connected (`NavigationController.serviceWanted`).
 */
class NavigationService : LifecycleService() {
    /** `startForeground` succeeded: only then may the service post updates or stop itself. */
    private var promoted = false

    /** The newest start: stopping only up to it leaves a start that is still on its way alone. */
    private var lastStartId = 0

    /** Where the trip goes whose live update was swiped away: it doesn't get another one. */
    private var swipedFor: Place? = null

    /** The vehicle on the bar, facing the way the bar goes: one drawing per trip, not per post. */
    private var tracker: Pair<NavigationIcon, IconCompat>? = null

    private val navigation get() = (application as OwmApp).container.navigation
    private val live get() = (application as OwmApp).container.live

    override fun onCreate() {
        super.onCreate()
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channelNavigation), NotificationManager.IMPORTANCE_LOW)
                .apply { setShowBadge(false) },
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_TRIP, getString(R.string.channelTrip), NotificationManager.IMPORTANCE_DEFAULT).apply {
                setShowBadge(false)
                setSound(null, null)
                enableVibration(false)
            },
        )
        lifecycleScope.launch {
            combine(navigation.state, navigation.serviceWanted, live.state) { state, wanted, _ -> if (wanted) shown(state) else null }
                .distinctUntilChangedBy { it?.copy(bar = null) }
                .collect { shown ->
                    if (!promoted) return@collect
                    if (shown == null) finish() else manager.notify(NOTIFICATION_ID, notification(shown))
                }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        lastStartId = startId
        if (intent?.action == ACTION_SWIPED) {
            // from here on an ordinary notification again, with the next change of the turn
            // (a plain start, not startForegroundService: it may end without a notification)
            swipedFor = navigation.state.value?.destination
            if (!promoted) stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_STOP_NAVIGATION) navigation.stop()
        if (intent?.action == ACTION_STOP_LIVE) live.stop()
        // Always first: a service started with startForegroundService that stops without
        // having called startForeground crashes the app (also when the trip ended in between).
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification(shown(navigation.state.value)),
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0,
            )
            promoted = true
            navigation.onServiceStarted()
        } catch (e: RuntimeException) {
            // Android 14+: no location in the background (started from the car with the phone
            // locked), or location is switched off. The screens say so; opening the app on the
            // phone tries again.
            Log.w("OpenWebMap", "navigation service not started: not allowed in the foreground", e)
            navigation.onServiceRefused()
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (!navigation.serviceWanted.value) finish()
        return START_NOT_STICKY
    }

    private fun finish() {
        promoted = false
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        // not a plain stopSelf(): if the service is wanted again and that start is already
        // on its way, stopping it now would crash the app ("did not then call startForeground")
        stopSelfResult(lastStartId)
    }

    override fun onDestroy() {
        // nothing of ours may stay in the notification shade once the service is gone
        getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID)
        navigation.onServiceStopped()
        super.onDestroy()
    }

    private fun shown(state: NavState?): Shown {
        val sharing = live.state.value?.takeIf { it.running }
        // no trip: the service runs for a live location share, or for a connected car screen
        if (state == null || state.arrived) {
            if (sharing != null) {
                return Shown(R.drawable.ic_share, getString(R.string.liveSharing, clockTime(this, sharing.expiresAt)), getString(R.string.liveShareNotice), live = true)
            }
            return Shown(R.drawable.ic_navigation, getString(R.string.carPositionNotice), null)
        }
        val strings = (application as OwmApp).container.strings
        val locale = Locale.forLanguageTag(strings.locale)
        val progress = state.progress
        val next = progress?.next
        val instruction = next?.let { tidyInstruction(withOneLanguage(it.instruction, it.streetNames, strings.language), strings.language) }
        val turn = state.turnShown
        val title = when {
            // without a position the last turn is where the car was: no turn with a distance
            // (also not in the car's rail, which is fed from here), but what is missing
            state.gps == GpsProblem.DENIED -> getString(R.string.gpsDenied)
            state.gps == GpsProblem.UNAVAILABLE -> getString(R.string.locationOff)
            state.gps == GpsProblem.WAITING -> getString(R.string.gpsWaiting)
            state.status != RouteStatus.READY ->
                getString(routeStatusText(state))
            turn == TurnShown.LIVE && progress != null -> "${formatDistance(progress.distanceToNextM, locale, strings.distanceUnits)} · $instruction"
            turn == TurnShown.TO_ROUTE -> getString(R.string.toRoute)
            else -> getString(R.string.navigationRunning)
        }
        val text = when {
            // the turn of the last position, said to be that
            turn == TurnShown.LAST_KNOWN -> getString(R.string.lastKnownTurn, instruction)
            progress != null -> "${formatDuration(state.remainingS, strings)} · ${formatDistance(progress.remainingM, locale, strings.distanceUnits)}"
            else -> state.destination?.name
        }
        val icon = if (next != null && turn == TurnShown.LIVE) maneuverIcon(next.type, next.driveOnLeft) else R.drawable.ic_navigation
        // a trip while the location is shared: said too, and it can be stopped from here
        return Shown(
            icon, title,
            if (sharing != null) listOfNotNull(text, getString(R.string.liveLocationShared)).joinToString(" · ") else text,
            mode = state.route.mode,
            live = sharing != null,
            chip = if (turn == TurnShown.LIVE && progress != null) formatDistance(progress.distanceToNextM, locale, strings.distanceUnits) else null,
            bar = state.tripBar,
            vehicle = state.vehicleIcon,
        )
    }

    private fun notification(shown: Shown): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = NotificationCompat.Builder(this, if (shown.mode != null) CHANNEL_TRIP else CHANNEL)
            .setSmallIcon(shown.icon)
            .setContentTitle(shown.title)
            .setContentText(shown.text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        if (shown.mode?.motorised == true) {
            // Android Auto shows the next turn from this notification while another app is
            // on the car's screen; a tap there brings our screen back
            builder.extend(
                CarAppExtender.Builder()
                    .setContentTitle(shown.title)
                    .setContentText(shown.text ?: "")
                    .setSmallIcon(shown.icon)
                    .setImportance(NotificationManager.IMPORTANCE_LOW)
                    .setContentIntent(
                        CarPendingIntent.getCarApp(
                            this, 2,
                            Intent(Intent.ACTION_VIEW).setComponent(ComponentName(this, OwmCarAppService::class.java)),
                            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                        ),
                    )
                    .build(),
            )
        }
        if (shown.mode != null) {
            // The lock screen and Stop action stay available for walks and bike rides too.
            builder.setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            val stop = PendingIntent.getService(
                this, 1,
                Intent(this, NavigationService::class.java).setAction(ACTION_STOP_NAVIGATION),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            builder.addAction(0, getString(R.string.stopNavigation), stop)
        }
        if (shown.live) {
            val stopLive = PendingIntent.getService(
                this, 3,
                Intent(this, NavigationService::class.java).setAction(ACTION_STOP_LIVE),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            builder.addAction(0, getString(R.string.liveStop), stopLive)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA && shown.bar != null && shown.vehicle != null) liveUpdate(builder, shown.bar, shown.vehicle, shown.chip)
        return builder.build()
    }

    /**
     * Android 16+: the trip on a bar, and the request to show the turn as a live update (in the
     * status bar over other apps, and at the top of the lock screen). Android decides, and the
     * user can switch it off for the app: then it is the notification of before with the bar.
     */
    private fun liveUpdate(builder: NotificationCompat.Builder, bar: TripBar, vehicle: NavigationIcon, chip: String?) {
        builder.setStyle(
            NotificationCompat.ProgressStyle()
                .addProgressSegment(NotificationCompat.ProgressStyle.Segment(bar.lengthM))
                .setProgressPoints(bar.stopsM.take(STOPS_ON_BAR).map { NotificationCompat.ProgressStyle.Point(it) })
                .setProgress(bar.doneM)
                .setProgressTrackerIcon(trackerIcon(vehicle)),
        )
        if (navigation.state.value?.destination.let { it != null && it == swipedFor }) return
        val swiped = PendingIntent.getService(
            this, 4,
            Intent(this, NavigationService::class.java).setAction(ACTION_SWIPED),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        builder.setRequestPromotedOngoing(true).setShortCriticalText(chip).setDeleteIntent(swiped)
    }

    /** The map draws its vehicles from above, facing north. The bar goes to the right. */
    private fun trackerIcon(vehicle: NavigationIcon): IconCompat {
        tracker?.takeIf { it.first == vehicle }?.let { return it.second }
        val north = checkNotNull(ContextCompat.getDrawable(this, vehicle.drawable)).toBitmap()
        val east = Bitmap.createBitmap(north, 0, 0, north.width, north.height, Matrix().apply { setRotate(90f) }, true)
        return IconCompat.createWithBitmap(east).also { tracker = vehicle to it }
    }
}
