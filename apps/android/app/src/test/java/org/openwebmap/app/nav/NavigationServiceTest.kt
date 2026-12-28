package org.openwebmap.app.nav

import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import androidx.car.app.notification.CarAppExtender
import androidx.core.app.NotificationCompat
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.car.CarTest
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController

/** The trip's notification on Android 16+, where it asks to be a live update. */
class NavigationServiceTest : CarTest() {
    private val manager get() = app.getSystemService(NotificationManager::class.java)
    private val shown: Notification get() = manager.activeNotifications.single().notification
    private val style get() = NotificationCompat.Style.extractStyleFromNotification(shown) as NotificationCompat.ProgressStyle
    private val asksForLiveUpdate get() = NotificationCompat.isRequestPromotedOngoing(shown)
    private lateinit var service: ServiceController<NavigationService>

    /** A trip under way needs the service: without one it would end at once. */
    private fun startService() {
        service = Robolectric.buildService(NavigationService::class.java).create().startCommand(0, 1)
    }

    @After
    fun end() {
        container.navigation.stop()
        service.destroy()
    }

    @Test
    fun `the turn is a live update with its distance in the status bar, and the car gets what it got`() {
        startTrip()
        startService()
        val route = container.navigation.state.value!!.route
        driveTo(route.shape[1])
        idle()
        assertTrue(asksForLiveUpdate)
        assertTrue(shown.hasPromotableCharacteristics())
        val title = shown.extras.getString(Notification.EXTRA_TITLE)!!
        val chip = shown.shortCriticalText!!
        assertTrue("$chip in $title", title.startsWith("$chip · "))
        assertTrue(chip, chip.length <= 7)
        val car = CarAppExtender(shown)
        assertEquals(title, car.contentTitle.toString())
        assertEquals(shown.extras.getString(Notification.EXTRA_TEXT), car.contentText.toString())
        assertEquals(shown.smallIcon.resId, car.smallIcon)
        assertEquals("End", shown.actions.single().title.toString())
    }

    @Test
    fun `without a position the status bar shows no distance`() {
        startTrip()
        startService()
        driveTo(container.navigation.state.value!!.route.shape[1])
        idle()
        assertTrue(shown.shortCriticalText != null)
        idle(20_000)
        assertNull(shown.shortCriticalText)
        assertTrue(asksForLiveUpdate)
    }

    @Test
    fun `the bar shows the next four stops, and moving along it is no reason to post`() {
        val route = routes().first()
        val cum = cumulative(route.shape)
        val stops = (1..5).map { Place(id = "s$it", name = "Stop $it", lngLat = pointAlong(route.shape, cum, cum.last() * it / 6).point) }
        val ends = listOf(route.shape.first(), route.shape.last()).map { Place(id = "end", name = "End", lngLat = it) }
        container.navigation.start(route, listOf(ends[0]) + stops + ends[1], RouteOptions())
        startService()
        driveTo(route.shape.first())
        idle()
        assertEquals(cum.last(), style.progressMax.toDouble(), 5.0)
        assertEquals(4, style.progressPoints.size)
        assertEquals(cum.last() / 6, style.progressPoints.first().position.toDouble(), 5.0)
        // a few metres on: the same texts, so the same notification
        val before = shown
        driveTo(pointAlong(route.shape, cum, 3.0).point)
        idle()
        assertTrue(container.navigation.state.value!!.progress!!.snap.alongM > 0)
        assertSame(before, shown)
    }

    @Test
    fun `swiped away, the trip goes on with an ordinary notification, and the next trip has a live update again`() {
        startTrip()
        startService()
        val route = container.navigation.state.value!!.route
        driveTo(route.shape[1])
        idle()
        val swipe = shadowOf(shown.deleteIntent).savedIntent
        manager.cancelAll()
        service.get().onStartCommand(Intent(swipe), 0, 2)
        idle()
        assertEquals(0, manager.activeNotifications.size)
        driveTo(route.shape[route.shape.size / 2])
        idle()
        assertFalse(asksForLiveUpdate)
        assertEquals("End", shown.actions.single().title.toString())
        val back = Place(id = "back", name = "Back", lngLat = route.shape.first())
        container.navigation.start(route, listOf(Place(id = "a", name = "A", lngLat = route.shape.last()), back), RouteOptions())
        driveTo(route.shape[1])
        idle()
        assertTrue(asksForLiveUpdate)
    }
}
