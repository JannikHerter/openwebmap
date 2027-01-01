package org.openwebmap.app.car

import android.os.SystemClock
import androidx.car.app.model.ListTemplate
import androidx.car.app.model.Row
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace

class DestinationsScreenTest : CarTest() {
    private fun place(id: String, name: String = id) = Place(id = id, name = name, lngLat = LngLat(6.95, 50.94), address = "$name street")
    private fun rows(template: Any): List<Row> = (template as ListTemplate).singleList!!.rows
    private fun List<Row>.titles() = map { it.title.toString() }

    @Test
    fun `nearby first, then home and work, saved and recent places`() {
        container.places.update {
            it.copy(
                saved = listOf(SavedPlace(place("cafe")), SavedPlace(place("office"), PlaceLabel.WORK), SavedPlace(place("flat"), PlaceLabel.HOME)),
                // a saved place is not listed a second time as a recent one
                recent = listOf(place("cafe"), place("museum")),
            )
        }
        val screen = show(DestinationsScreen(env))
        val rows = rows(screen.onGetTemplate())
        assertEquals(listOf("Nearby", "Home", "Work", "cafe", "museum"), rows.titles())
        assertTrue(rows[0].isBrowsable)
        assertEquals("flat, flat street", rows[1].texts.single().toString())
        assertEquals("cafe street", rows[3].texts.single().toString())

        rows[4].click()
        idle()
        assertTrue(screens.screensPushed.last() is RoutePreviewScreen)
        rows[0].click()
        idle()
        assertTrue(screens.screensPushed.last() is CategoriesScreen)
    }

    @Test
    fun `no more rows than the host shows, and names of any length`() {
        container.places.update { p -> p.copy(recent = (1..40).map { place("r$it", "x".repeat(400)) }) }
        val rows = rows(show(DestinationsScreen(env)).onGetTemplate())
        // the test host can't be asked: the library's default of six
        assertEquals(6, rows.size)
        assertEquals(120, rows[1].title.toString().length)
    }

    @Test
    fun `with nothing saved there is still the way to places nearby`() {
        assertEquals(listOf("Nearby"), rows(show(DestinationsScreen(env)).onGetTemplate()).titles())
    }

    @Test
    fun `a place saved on the phone shows up`() {
        val screen = show(DestinationsScreen(env))
        container.places.update { it.copy(recent = listOf(place("museum"))) }
        idle()
        assertEquals(listOf("Nearby", "museum"), rows(screen.onGetTemplate()).titles())
    }

    @Test
    fun `categories lead to the places of their kind`() {
        val screen = show(CategoriesScreen(env))
        val rows = rows(screen.onGetTemplate())
        assertEquals("Gas stations", rows.first().title.toString())
        assertTrue(rows.all { it.isBrowsable && it.image != null })
        rows.first().click()
        idle()
        assertTrue(screens.screensPushed.last() is NearbyScreen)
    }

    @Test
    fun `places nearby load and are listed with their distance`() {
        val screen = show(NearbyScreen(env, Category.FUEL))
        assertTrue((screen.onGetTemplate() as ListTemplate).isLoading)
        idle(100)
        val template = screen.onGetTemplate() as ListTemplate
        assertFalse(template.isLoading)
        assertEquals("Gas stations", template.title.toString())
        val rows = rows(template)
        assertEquals(listOf("Total", "Aral", "Shell", "Shell"), rows.titles())
        assertTrue(http.requests.single().startsWith("GET /api/search/reverse"))
        rows[1].click()
        idle()
        assertTrue(screens.screensPushed.last() is RoutePreviewScreen)
    }

    @Test
    fun `location off skips the wait and retry waits for a new position`() {
        location.emit(Fix(COLOGNE, elapsedMs = SystemClock.elapsedRealtime()))
        location.isEnabled = false
        idle(61_000)
        val screen = show(NearbyScreen(env, Category.FUEL))
        assertFalse((screen.onGetTemplate() as ListTemplate).isLoading)
        val retry = rows(screen.onGetTemplate()).single()
        assertEquals("Try again", retry.title.toString())
        assertEquals(carContext.getString(R.string.locationOff), retry.texts.single().toString())
        assertTrue(http.requests.isEmpty())

        location.isEnabled = true
        retry.click()
        idle(19_000)
        assertTrue((screen.onGetTemplate() as ListTemplate).isLoading)
        assertTrue(http.requests.isEmpty())
        driveTo(COLOGNE)
        idle(100)
        assertEquals("Total", rows(screen.onGetTemplate()).first().title.toString())
        assertTrue(http.requests.single().startsWith("GET /api/search/reverse"))
    }

    @Test
    fun `location off prevents a nearby search even with a recent position`() {
        location.isEnabled = false
        val screen = show(NearbyScreen(env, Category.FUEL))
        idle(100)
        assertTrue(http.requests.isEmpty())
        assertEquals("Try again", rows(screen.onGetTemplate()).single().title.toString())
    }

    @Test
    fun `nothing nearby, no connection and no position are said`() {
        http.nearbyAnswer = """{"features":[]}"""
        var screen = show(NearbyScreen(env, Category.ATM))
        idle(100)
        var list = (screen.onGetTemplate() as ListTemplate).singleList!!
        assertTrue(list.items.isEmpty())
        assertEquals("Nothing found nearby.", list.noItemsMessage.toString())

        http.offline = true
        screen = show(NearbyScreen(env, Category.ATM))
        idle(100)
        var row = rows(screen.onGetTemplate()).single()
        assertEquals("Try again", row.title.toString())
        assertEquals("Search is not available right now.", row.texts.single().toString())
        // the row tries again
        http.offline = false
        http.nearbyAnswer = FakeHttp().nearbyAnswer
        row.click()
        idle(100)
        assertEquals(4, rows(screen.onGetTemplate()).size)

        location.hasPermission = false
        screen = show(NearbyScreen(env, Category.ATM))
        idle(100)
        row = rows(screen.onGetTemplate()).single()
        assertEquals("Your position can't be found right now.", row.texts.single().toString())
    }
}
