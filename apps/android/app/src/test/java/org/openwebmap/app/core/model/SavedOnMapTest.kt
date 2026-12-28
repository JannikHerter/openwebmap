package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/** The web app's place/savedOnMap.test.ts. */
class SavedOnMapTest {
    private fun place(id: String, vararg lists: String, label: PlaceLabel? = null, ownLabel: String? = null) =
        SavedPlace(Place(id, id, LngLat(6.0, 50.0)), label = label, ownLabel = ownLabel).withLists(lists.toList())

    private fun shown(saved: List<SavedPlace>, vararg hidden: String) =
        placesShown(saved, hidden.toSet()).map { "${it.icon} ${it.name}" }

    @Test
    fun aPlaceIsShownWhileOneOfItsListsIsOnWithThatListsIcon() {
        val saved = listOf(place("both", "🏖️ Holiday", "🍽️ Food"), place("plain", "Köln", "🍽️ Food"), place("none"))
        assertEquals(listOf("🏖️ both", "🍽️ plain", "⭐ none"), shown(saved))
        assertEquals(listOf("🍽️ both", "🍽️ plain", "⭐ none"), shown(saved, "🏖️ Holiday"))
        assertEquals(listOf("🏖️ both", "⭐ plain"), shown(saved, "🍽️ Food", ""))
        assertEquals(listOf("⭐ plain", "⭐ none"), shown(saved, "🏖️ Holiday", "🍽️ Food"))
    }

    @Test
    fun placesWithALabelComeFirstUnderTheUsersOwnWordAndIcon() {
        val saved = listOf(
            place("a"),
            place("home", label = PlaceLabel.HOME),
            place("Neumarkt 12", "🏖️ Holiday", ownLabel = "👵 Granny"),
            place("FitX", "💪 Sport", ownLabel = "Gym"),
        )
        assertEquals(listOf("🏠 home", "👵 Granny", "💪 Gym", "⭐ a"), shown(saved))
        // its label doesn't keep a place on the map when its lists are off
        assertEquals(listOf("🏠 home", "💪 Gym", "⭐ a"), shown(saved, "🏖️ Holiday"))
    }

    @Test
    fun aRenamedListStaysSwitchedOffAndOneThatIsGoneIsForgotten() {
        assertEquals(setOf("🍽️ Food"), hiddenAfterRename(setOf("Food"), "Food", "🍽️ Food", merged = false))
        assertEquals(emptySet<String>(), hiddenAfterRename(setOf("Food"), "Fod", "Food", merged = false))
        assertEquals(setOf("Food"), hiddenAfterRename(setOf("Food"), "Food", "Holiday", merged = true))
        assertEquals(setOf(""), hiddenAfterRename(setOf(""), "Food", "Holiday", merged = false))
        assertEquals(setOf("", "🍽️ Food"), tidyHidden(setOf("", "Food", "🍽️ Food"), listOf(place("a", "Köln", "🍽️ Food"))))
    }
}
