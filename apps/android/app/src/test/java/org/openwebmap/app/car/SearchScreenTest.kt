package org.openwebmap.app.car

import androidx.car.app.OnDoneCallback
import androidx.car.app.model.SearchTemplate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchScreenTest : CarTest() {
    private val done = object : OnDoneCallback {}
    private fun SearchScreen.template() = onGetTemplate() as SearchTemplate
    private fun SearchScreen.type(text: String) {
        template().searchCallbackDelegate.sendSearchTextChanged(text, done)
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
    fun `an answer to an older text is dropped`() {
        val screen = show(SearchScreen(env))
        screen.type("Rudolf")
        idle(260)
        // the request for "Rudolf" is on its way when the text changes
        screen.type("nowhere at all")
        idle(1_600)
        val list = screen.template().itemList!!
        assertTrue(list.items.isEmpty())
        assertEquals("No results", list.noItemsMessage.toString())
    }

    @Test
    fun `submitting searches at once, and an empty box clears the list`() {
        val screen = show(SearchScreen(env))
        screen.template().searchCallbackDelegate.sendSearchSubmitted("Rudolfplatz", done)
        idle()
        assertEquals("Searching…", screen.template().itemList!!.noItemsMessage.toString())
        idle(1_500)
        assertFalse(screen.template().itemList!!.items.isEmpty())
        screen.type("")
        assertEquals("", screen.template().initialSearchText)
        assertNull(screen.template().itemList)
        assertFalse(screen.template().isLoading)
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
