package org.openwebmap.app

import androidx.compose.material3.Surface
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.Locales
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.intl.LocaleList
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.LezCarRules
import org.openwebmap.app.core.api.LezZone
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.ui.RouteZones
import org.openwebmap.app.uitest.keepPicture
import java.time.LocalDate
import java.util.Locale

@RunWith(AndroidJUnit4::class)
class RouteZonesTest {
    @get:Rule
    val compose = createComposeRule()

    /** The zone on a route of this vehicle. */
    private fun show(vehicle: Vehicle) {
        val zone = LezZone("Zone de basses émissions Bruxelles - Lage-emissiezone Brussel", "environmental", "all", url = "https://lez.brussels/", car = LezCarRules(6, 3, LocalDate.of(2026, 1, 21)))
        val route = Route("drive", TravelMode.CAR, vehicle.costing, shape = emptyList(), maneuvers = emptyList(), lengthM = 16000.0, timeS = 1920.0)
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.Locales(LocaleList("en-US"))) {
                OwmTheme(ThemeChoice.LIGHT) {
                    Surface { RouteZones(listOf(zone), route, Locale.US) }
                }
            }
        }
    }

    @Test
    fun aTruckKeepsTheGeneralText() {
        show(Vehicle.TRUCK)
        compose.onNodeWithText("check whether your vehicle may enter").assertIsDisplayed()
        compose.onNodeWithText("Euro", substring = true).assertDoesNotExist()
    }

    @Test
    fun aZoneWithKnownRulesShowsTheEuroClassesCarsNeed() {
        show(Vehicle.CAR)
        for (detail in listOf("Euro 6 (diesel)", "Euro 3 (petrol)", "OpenStreetMap", "2026")) {
            compose.onNodeWithText(detail, substring = true).assertIsDisplayed()
        }
        compose.onNodeWithText("Rules").assertHasClickAction().assertIsDisplayed()
        compose.onNodeWithTag("routeZones").keepPicture("RouteZonesTest/zone")
    }
}
