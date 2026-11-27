package org.openwebmap.app.car

import android.Manifest
import androidx.car.app.model.Action
import androidx.car.app.model.MessageTemplate
import androidx.car.app.navigation.model.NavigationTemplate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.model.Fix

class MainScreenTest : CarTest() {
    @Test
    fun `the map with search, destinations and the map buttons`() {
        val screen = show(MainScreen(env))
        val template = screen.onGetTemplate() as NavigationTemplate
        assertNull(template.navigationInfo)
        assertEquals(2, template.actionStrip!!.actions.size)
        val map = template.mapActionStrip!!.actions
        assertEquals(4, map.size)
        assertEquals(Action.TYPE_PAN, map.first().type)

        template.actionStrip!!.actions[0].click()
        template.actionStrip!!.actions[1].click()
        idle()
        assertTrue(screens.screensPushed[screens.screensPushed.size - 2] is SearchScreen)
        assertTrue(screens.screensPushed.last() is DestinationsScreen)
    }

    @Test
    fun `the map buttons zoom and re-centre the map`() {
        renderer.ready()
        env.map.onFix(Fix(COLOGNE))
        val screen = show(MainScreen(env))
        val map = (screen.onGetTemplate() as NavigationTemplate).mapActionStrip!!.actions
        env.map.onMovedByUser()
        map[1].click()
        map[2].click()
        map[2].click()
        idle()
        assertEquals(-1.0, renderer.zoomedBy, 1e-9)
        val before = renderer.cameraMoves
        map[3].click()
        idle()
        assertTrue(env.map.following)
        assertEquals(before + 1, renderer.cameraMoves)
    }

    @Test
    fun `without a server it says where to set one`() {
        container.settings.update { it.copy(serverUrl = "") }
        val screen = show(MainScreen(env))
        val template = screen.onGetTemplate() as MessageTemplate
        assertEquals("No map server set", template.title.toString())
        assertTrue(template.message.toString().contains("on your phone"))
        assertTrue(template.actions.isEmpty())

        // entered on the phone: the map shows without leaving the screen
        val shown = carContext.getCarService(androidx.car.app.testing.TestAppManager::class.java).templatesReturned.size
        container.settings.update { it.copy(serverUrl = "https://maps.example.org") }
        idle()
        assertTrue(carContext.getCarService(androidx.car.app.testing.TestAppManager::class.java).templatesReturned.size > shown)
        assertTrue(screen.onGetTemplate() is NavigationTemplate)
    }

    @Test
    fun `without location access it asks for it`() {
        location.hasPermission = false
        val screen = show(MainScreen(env))
        val template = screen.onGetTemplate() as MessageTemplate
        val allow = template.actions.single()
        assertEquals("Allow location access", allow.title.toString())

        allow.click()
        idle()
        val request = carContext.lastPermissionRequestInfo
        assertNotNull(request)
        assertEquals(
            listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
            request!!.permissionsRequested,
        )
        location.hasPermission = true
        request.listener.onRequestPermissionsResult(listOf(Manifest.permission.ACCESS_FINE_LOCATION), emptyList())
        assertEquals(1, location.permissionChanges)
        assertTrue(screen.onGetTemplate() is NavigationTemplate)
    }

    @Test
    fun `access given on the phone is noticed`() {
        location.hasPermission = false
        val screen = show(MainScreen(env))
        assertTrue(screen.onGetTemplate() is MessageTemplate)
        location.hasPermission = true
        idle(2_100)
        assertEquals(1, location.permissionChanges)
        assertTrue(screen.onGetTemplate() is NavigationTemplate)
    }

    @Test
    fun `works on the oldest host we accept`() {
        apiLevel(2)
        assertTrue(show(MainScreen(env)).onGetTemplate() is NavigationTemplate)
    }
}
