package org.openwebmap.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredWidth
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.Locales
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.Forecast
import org.openwebmap.app.core.api.ForecastDay
import org.openwebmap.app.core.api.ForecastHour
import org.openwebmap.app.core.api.ForecastStation
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.ForecastSection
import org.openwebmap.app.ui.LocalDistanceUnits
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.uitest.keepPicture
import java.time.Instant
import java.time.ZoneId
import java.util.TimeZone

/** The place card's weather: the hours behind its headline. */
@RunWith(AndroidJUnit4::class)
class PlaceForecastTest {
    @get:Rule
    val compose = createComposeRule()

    private val deviceZone = TimeZone.getDefault()

    @After
    fun resetZone() = TimeZone.setDefault(deviceZone)

    private val first = Instant.parse("2026-03-10T12:00:00Z")

    /** 24 hours from noon in Berlin's winter, one of them wet: 15:00 to 16:00 there. */
    private val forecast = Forecast(
        station = ForecastStation("KOELN/BONN", 12.0),
        hours = List(24) { i ->
            ForecastHour(first.plusSeconds(i * 3600L).toString(), 8.0 + i, if (i == 3) "rain" else "clear", if (i == 3) 0.4 else 0.0, 10.0 + i)
        },
        days = listOf(ForecastDay("2026-03-10", 3.0, 11.0, 4.2, "rain"), ForecastDay("2026-03-11", 2.0, 14.0, 0.0, "clear")),
    )

    private fun show(language: String, zone: String, units: DistanceUnits = DistanceUnits.KILOMETRES) {
        TimeZone.setDefault(TimeZone.getTimeZone("Europe/Berlin"))
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.Locales(LocaleList(language))) {
                CompositionLocalProvider(LocalDistanceUnits provides units) {
                    OwmTheme(ThemeChoice.LIGHT) {
                        Box(Modifier.requiredWidth(360.dp)) {
                            ForecastSection(forecast, "place", ZoneId.of(zone), first.minusSeconds(1800).toEpochMilli())
                        }
                    }
                }
            }
        }
    }

    private fun hour(text: String) {
        compose.onNodeWithTag("forecastHours").performScrollToNode(hasContentDescription(text))
        compose.onNodeWithContentDescription(text).assertExists()
    }

    @Test
    fun aTapOpensEveryHourWithItsRainAndWind() {
        show("de-DE", "Europe/Berlin")
        val headline = compose.onNodeWithTag("forecastNow")
        compose.onNodeWithTag("forecastHours").assertDoesNotExist()
        headline.assert(SemanticsMatcher.keyIsDefined(SemanticsActions.Expand)).performClick()
        headline.assert(SemanticsMatcher.keyIsDefined(SemanticsActions.Collapse))
        compose.onNodeWithTag("placeForecast").keepPicture("PlaceForecastTest/hours-de")
        // by when an hour begins: the rain of 15 to 16 h stands at three
        hour("14:00, klar, 9°, Wind 11 km/h")
        hour("15:00, Regen, 10°, Niederschlag 0,4 mm, Wind 12 km/h")
        // the last of the 24
        hour("11:00, klar, 30°, Wind 32 km/h")
        compose.onNodeWithText("Ortszeit", substring = true).assertDoesNotExist()
        headline.performClick()
        compose.onNodeWithTag("forecastHours").assertDoesNotExist()
    }

    @Test
    fun theHoursAreOnThePlacesClockAndSaySo() {
        show("de-DE", "Europe/Lisbon", DistanceUnits.MILES)
        compose.onNodeWithTag("forecastNow").performClick()
        compose.onNodeWithText("Nächste Stunden · Ortszeit").assertExists()
        // the same hour, 14:00 in Lisbon; the wind follows the distance unit
        hour("14:00, Regen, 10°, Niederschlag 0,4 mm, Wind 7 mi/h")
        compose.onNodeWithTag("placeForecast").keepPicture("PlaceForecastTest/hours-elsewhere")
    }
}
