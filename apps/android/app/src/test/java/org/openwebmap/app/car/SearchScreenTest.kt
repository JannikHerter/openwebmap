package org.openwebmap.app.car

import androidx.car.app.OnDoneCallback
import androidx.car.app.model.SearchTemplate
import androidx.car.app.testing.TestAppManager
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok

class SearchScreenTest : CarTest() {
    private val done = object : OnDoneCallback {}
    private fun SearchScreen.template() = onGetTemplate() as SearchTemplate
    private fun SearchScreen.type(text: String) {
        template().searchCallbackDelegate.sendSearchTextChanged(text, done)
        this@SearchScreenTest.idle()
    }

    private fun SearchScreen.submit(text: String) {
        template().searchCallbackDelegate.sendSearchSubmitted(text, done)
        this@SearchScreenTest.idle()
    }

    @Test
    fun `typing searches once per pause, around the car`() {
        val screen = show(SearchScreen(env))
        assertNull(screen.template().itemList)
        assertEquals("Search places and addresses", screen.template().searchHint)

        screen.type("Rud")
        idle(100)
        screen.type("Rudolf")
        idle(100)
        // still typing: nothing asked yet
        assertTrue(http.requests.isEmpty())
        idle(25)
        val loading = screen.template()
        assertFalse(loading.isLoading)
        assertEquals("Searching…", loading.itemList!!.noItemsMessage.toString())
        assertEquals("Rudolf", loading.initialSearchText)
        assertTrue(loading.isShowKeyboardByDefault)
        idle(1_500)
        val template = screen.template()
        assertFalse(template.isLoading)
        assertEquals("Rudolf", template.initialSearchText)
        assertTrue(template.isShowKeyboardByDefault)
        val rows = template.itemList!!.rows
        assertEquals("Rudolfplatz", rows.first().title.toString())
        assertTrue(rows.size <= 6)
        // only the last text was looked up
        assertTrue(http.requests.all { it.endsWith("q=Rudolf") })

        rows.first().click()
        idle()
        assertTrue(screens.screensPushed.last() is RoutePreviewScreen)
    }

    @Test
    fun `returning to a spelling immediately shows its rows without another request`() {
        val screen = show(SearchScreen(env))
        screen.type("Rudolf")
        idle(1_000)
        val requests = http.requests.size
        screen.type("")
        screen.type("Rudolf")
        assertEquals("Rudolfplatz", screen.template().itemList!!.rows.first().title.toString())
        idle(1_000)
        assertEquals(requests, http.requests.size)
    }

    @Test
    fun `editing during submit drops both answers to the old text`() {
        val screen = show(SearchScreen(env))
        screen.type("Rudolf")
        idle(130)
        screen.submit("Rudolf")
        screen.type("nowhere at all")
        idle(30)
        assertTrue(screen.template().itemList!!.items.isEmpty())
        idle(1_600)
        val list = screen.template().itemList!!
        assertTrue(list.items.isEmpty())
        assertEquals("No results", list.noItemsMessage.toString())
    }

    @Test
    fun `submit skips the typing pause, retries completed searches and an empty box clears the list`() {
        val screen = show(SearchScreen(env))
        screen.type("Rudolfplatz")
        screen.submit("Rudolfplatz")
        assertEquals("Searching…", screen.template().itemList!!.noItemsMessage.toString())
        assertEquals(4, http.requests.size)
        idle(1_500)
        assertFalse(screen.template().itemList!!.items.isEmpty())
        screen.submit("Rudolfplatz")
        assertEquals(8, http.requests.size)
        screen.type("")
        idle(1_500)
        assertEquals("", screen.template().initialSearchText)
        assertNull(screen.template().itemList)
        assertFalse(screen.template().isLoading)
    }

    @Test
    fun `the matching lookup gives selectable rows while submit gets fresh results`() {
        val screen = show(SearchScreen(env))
        val typed = CompletableDeferred<HttpResponse>()
        val submitted = CompletableDeferred<HttpResponse>()
        http.searchAnswer = { typed.await() }
        screen.type("Kölner Dom")
        idle(400)
        // parked: the next GPS fixes are some metres away
        driveTo(LngLat(COLOGNE.lon + 0.0001, COLOGNE.lat), speedMps = 0.0)
        http.searchAnswer = { submitted.await() }
        screen.submit("Kölner Dom")
        assertEquals(8, http.requests.size)
        driveTo(LngLat(COLOGNE.lon, COLOGNE.lat + 0.0001), speedMps = 0.0)

        typed.complete(ok(fixture("search/lookup-cologne-cathedral-en.json")))
        idle()
        val shown = carContext.getCarService(TestAppManager::class.java).templatesReturned.last().second as SearchTemplate
        val rows = shown.itemList!!.rows
        assertEquals(listOf("Cologne Cathedral", "Cologne Cathedral Treasury", "Kölner Dommusik"), rows.map { it.title.toString() })
        rows.first().click()
        idle()
        assertTrue(screens.screensPushed.last() is RoutePreviewScreen)

        submitted.complete(ok(fixture("search/reverse-koelner-dom-en.json")))
        idle()
        assertEquals("Cologne Cathedral", screen.template().itemList!!.rows.single().title.toString())
        val count = screens.screensPushed.size
        rows.last().click()
        idle()
        assertEquals(count, screens.screensPushed.size)
    }

    @Test
    fun `a missing optional answer cannot show a partial list ahead of submit`() {
        val screen = show(SearchScreen(env))
        val typed = CompletableDeferred<HttpResponse>()
        http.searchAnswer = { params ->
            if (params.any { it.first == "osm_tag" }) HttpResponse(503, "") else typed.await()
        }
        screen.type("Rudolfplatz")
        idle(400)
        http.searchAnswer = null
        screen.submit("Rudolfplatz")
        typed.complete(ok(fixture("search/lookup-cologne-cathedral-en.json")))
        idle()
        assertEquals("Searching…", screen.template().itemList!!.noItemsMessage.toString())
        idle(30)
        assertEquals("Rudolfplatz", screen.template().itemList!!.rows.first().title.toString())
    }

    @Test
    fun `moving the car drops earlier calls`() = earlierCallsDropped(moved = true)

    @Test
    fun `deliberately submitting again drops earlier calls`() = earlierCallsDropped(moved = false)

    private fun earlierCallsDropped(moved: Boolean) {
        val screen = show(SearchScreen(env))
        val typed = CompletableDeferred<HttpResponse>()
        val submitted = CompletableDeferred<HttpResponse>()
        http.searchAnswer = { typed.await() }
        screen.type("Rudolfplatz")
        idle(400)
        if (moved) driveTo(RUDOLFPLATZ.lngLat)
        http.searchAnswer = { submitted.await() }
        screen.submit("Rudolfplatz")
        val old = ok(fixture("search/lookup-cologne-cathedral-en.json"))
        if (moved) {
            typed.complete(old)
            idle()
            assertTrue(screen.template().itemList!!.items.isEmpty())
        }
        http.searchAnswer = null
        screen.submit("Rudolfplatz")
        typed.complete(old)
        submitted.complete(old)
        idle()
        assertTrue(screen.template().itemList!!.items.isEmpty())
        idle(30)
        assertEquals("Rudolfplatz", screen.template().itemList!!.rows.first().title.toString())
    }

    @Test
    fun `no connection is said`() {
        http.offline = true
        val screen = show(SearchScreen(env))
        screen.type("Rudolf")
        idle(2_000)
        assertEquals("Search is not available right now.", screen.template().itemList!!.noItemsMessage.toString())
    }

    @Test
    fun `coordinates are a destination without asking the server`() {
        val screen = show(SearchScreen(env))
        screen.type("50.9413, 6.9583")
        assertEquals("50.94130, 6.95830", screen.template().itemList!!.rows.single().title.toString())
        assertTrue(http.requests.isEmpty())
    }
}
