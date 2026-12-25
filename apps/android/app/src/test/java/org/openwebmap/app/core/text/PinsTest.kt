package org.openwebmap.app.core.text

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.TravelMode

/** The same cases as in the web app's directions/pins.test.ts. */
class PinsTest {
    private val work = "dir=9.1%2C48.7%3B9.2%2C48.8&names=Home%7COffice&mode=transit"
    private val gym = "dir=%3B9.3%2C48.9&names=%7CGym&mode=bicycle&bike=road"

    @Test
    fun aNameIsPartOfThePinAndTheTripStaysTheSame() {
        val named = renamedPin(work, "  My way \n to work & back ")
        assertEquals("My way to work & back", pinName(named))
        assertEquals(named, pinOf(listOf(gym, named), work))
        assertEquals(work, renamedPin(named, " "))
        assertEquals("", pinName(work))
        assertEquals(60, pinName(renamedPin(work, "x".repeat(100))).length)
        assertEquals(listOf("Home", "Office"), pinnedTrip(named)!!.stops.map { it!!.name })
    }

    @Test
    fun theSameTripWrittenAnotherWayIsTheSamePin() {
        // the web app writes + for a space and orders the parameters its own way
        val web = "dir=1%2C2%3B3%2C4&names=A+b%7CC&mode=auto&avoid=tolls%2Cferries"
        val android = "dir=1%2C2%3B3%2C4&names=A%20b%7CC&avoid=tolls%2Cferries&mode=auto"
        assertEquals(web, pinOf(listOf(web), android))
        assertNull(pinOf(listOf(web), "$android&eco=1"))
    }

    @Test
    fun aPinOfALinkOpensTheSameTrip() {
        val stops = listOf(null, Place("a", "Rathaus & Markt", LngLat(9.1, 48.7)))
        val link = directionsLink("https://maps.example/owm", stops, TravelMode.BIKE, false, RouteOptions())
        assertEquals(directionsLinkIn(link), pinnedTrip(pinOfLink(link)))
    }

    @Test
    fun pinsComeBackFromABackupWithTheirNames() {
        val places = listOf(SavedPlace(Place("n1", "Dom", LngLat(6.95, 50.94))))
        val pins = listOf(renamedPin(work, "Zur Arbeit"), gym)
        val file = toGeoJSON(places, pins)
        assertEquals(pins, readPins(file))
        assertEquals(listOf("Dom"), parsePlaces(file).map { it.place.name })
        val value = transferIn(transferLink(places, "https://maps.example", pins)!!)!!
        assertEquals(pins, readTransfer(value).trips)
        assertEquals(1, readTransfer(value).places.size)
    }

    @Test
    fun anOldBackupHasNoPins() {
        assertFalse("trips" in toGeoJSON(emptyList()))
        for (other in listOf(toGeoJSON(emptyList()), "", "null", "[]", "{", "<gpx></gpx>", """{"trips":"dir=1,2;3,4"}""")) {
            assertEquals(emptyList<String>(), readPins(other))
        }
    }

    @Test
    fun onlyTripsAreTakenWithoutADaysTimes() {
        val file = buildJsonObject {
            put(
                "trips",
                buildJsonArray {
                    add("$work&at=2026-12-26T08%3A00%3A00Z&arrive=1&after=1-2026&by=1-2026&title=Work")
                    add("place=9.1,48.7&name=No+trip")
                    add("dir=9.1,48.7;&names=Home|")
                    add("dir=500,48.7;900,1")
                    add("$work&names=${"x".repeat(4000)}")
                    add(JsonPrimitive(7))
                    add(JsonPrimitive(null as String?))
                },
            )
        }
        assertEquals(listOf(renamedPin(work, "Work")), readPins(file.toString()))
    }

    @Test
    fun importedPinsAreAddedAndOwnNamesStay() {
        val mine = listOf(renamedPin(work, "Work"), gym)
        val theirs = listOf(renamedPin(gym, "Sport"), renamedPin(work, "Office"), "dir=1%2C2%3B3%2C4&mode=auto")
        assertEquals(MergedPins(listOf(mine[0], theirs[0], theirs[2]), 2), mergePins(mine, theirs))
        assertEquals(MergedPins(mine, 0), mergePins(mine, mine))
        assertEquals(listOf(gym), mergePins(emptyList(), listOf(gym, gym)).pins)
    }
}
