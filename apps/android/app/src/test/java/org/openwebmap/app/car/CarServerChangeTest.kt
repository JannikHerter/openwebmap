@file:Suppress("DEPRECATION") // RoutePreviewNavigationTemplate

package org.openwebmap.app.car

import android.os.SystemClock
import androidx.car.app.OnDoneCallback
import androidx.car.app.model.ListTemplate
import androidx.car.app.model.SearchTemplate
import androidx.car.app.navigation.model.RoutePreviewNavigationTemplate
import kotlinx.coroutines.test.StandardTestDispatcher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.data.normalizeServerUrl

/** Hold the worker independently of the car host's main thread. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class CarServerChangeTest : CarTest() {
    override val compute = StandardTestDispatcher()

    private fun openFuel(): NearbyScreen {
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        show(CategoriesScreen(env))
        return show(NearbyScreen(env, Category.FUEL))
    }

    @Test
    fun `a position arriving after a server change needs a new Nearby selection`() {
        location.emit(Fix(COLOGNE, elapsedMs = SystemClock.elapsedRealtime() - 90_000))
        val screen = openFuel()
        assertTrue((screen.onGetTemplate() as ListTemplate).isLoading)
        assertTrue(http.requests.isEmpty())
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        driveTo(COLOGNE)
        compute.scheduler.advanceUntilIdle()
        idle()
        assertTrue(http.requests.isEmpty())
        assertTrue(screens.top is CategoriesScreen)

        (screens.top.onGetTemplate() as ListTemplate).singleList!!.rows.first().click()
        idle()
        compute.scheduler.advanceUntilIdle()
        idle()
        assertEquals(1, http.requests.size)
        assertEquals("Total", (screens.top.onGetTemplate() as ListTemplate).singleList!!.rows.first().title.toString())
    }

    @Test
    fun `a changed server closes a pending Nearby search`() {
        openFuel()
        compute.scheduler.runCurrent()
        assertTrue(http.requests.single().startsWith("GET /api/search/reverse"))
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        compute.scheduler.advanceUntilIdle()
        idle()
        assertTrue(screens.top is CategoriesScreen)
    }

    @Test
    fun `a changed server dismisses Nearby results and a late tap cannot route to one`() {
        val screen = openFuel()
        compute.scheduler.advanceUntilIdle()
        idle()
        val row = (screen.onGetTemplate() as ListTemplate).singleList!!.rows.first()
        assertEquals("Total", row.title.toString())
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        row.click()
        idle()
        compute.scheduler.runCurrent()
        assertEquals(1, http.requests.size)
        assertTrue(screens.top is CategoriesScreen)
    }

    @Test
    fun `a queued query never reaches a different server until the driver submits again`() {
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        val screen = show(SearchScreen(env))
        fun template() = screen.onGetTemplate() as SearchTemplate
        val done = object : OnDoneCallback {}
        template().searchCallbackDelegate.sendSearchSubmitted("Rudolf", done)
        idle()
        assertEquals("Searching…", template().itemList!!.noItemsMessage.toString())
        assertTrue(http.requests.isEmpty())

        container.settings.update { it.copy(serverUrl = "https://second.example") }
        compute.scheduler.advanceUntilIdle()
        idle()
        // The host can echo the text as it displays the cleared template.
        template().searchCallbackDelegate.sendSearchTextChanged("Rudolf", done)
        idle(500)
        compute.scheduler.advanceUntilIdle()
        idle()
        assertTrue(http.requests.isEmpty())
        assertNull(template().itemList)

        template().searchCallbackDelegate.sendSearchSubmitted("Rudolf", done)
        idle()
        compute.scheduler.advanceUntilIdle()
        idle()
        val row = template().itemList!!.rows.first()
        assertEquals("Rudolfplatz", row.title.toString())
        val count = http.requests.size
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        idle()
        assertNull(template().itemList)
        row.click()
        idle()
        compute.scheduler.advanceUntilIdle()
        assertEquals(count, http.requests.size)
    }

    @Test
    fun `a changed server cancels the route before its reply can start a trace`() {
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        renderer.ready()
        val screen = show(RoutePreviewScreen(env, RoutePreviewScreen.Target.Known(RUDOLFPLATZ)))
        compute.scheduler.runCurrent()
        assertTrue("POST /api/route/route" in http.requests)
        val count = http.requests.size
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        compute.scheduler.advanceUntilIdle()
        idle()
        assertEquals(count, http.requests.size)
        assertTrue(renderer.routes.isEmpty())
        val preview = screen.onGetTemplate() as RoutePreviewNavigationTemplate
        assertEquals("Try again", preview.navigateAction!!.title.toString())
    }

    @Test
    fun `saving the same normalized server leaves a queued search alone`() {
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        val screen = show(SearchScreen(env))
        fun template() = screen.onGetTemplate() as SearchTemplate
        template().searchCallbackDelegate.sendSearchSubmitted("Rudolf", object : OnDoneCallback {})
        idle()
        container.settings.update {
            it.copy(serverUrl = checkNotNull(normalizeServerUrl("https://FIRST.example/")), showTraffic = !it.showTraffic)
        }
        idle()
        compute.scheduler.advanceUntilIdle()
        idle()
        assertEquals("Rudolfplatz", template().itemList!!.rows.first().title.toString())
    }
}
