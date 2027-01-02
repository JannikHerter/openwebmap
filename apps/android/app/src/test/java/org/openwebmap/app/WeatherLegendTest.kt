package org.openwebmap.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.requiredWidth
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.Locales
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.AirStation
import org.openwebmap.app.core.api.RadarAround
import org.openwebmap.app.core.api.RadarFrame
import org.openwebmap.app.core.api.RadarFrames
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.parseLegends
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.AirScale
import org.openwebmap.app.ui.AirUi
import org.openwebmap.app.ui.LegendSurface
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.ui.RadarBar
import org.openwebmap.app.ui.RadarUi
import org.openwebmap.app.ui.cssColor
import org.openwebmap.app.ui.legendLabel
import java.util.TimeZone

@RunWith(AndroidJUnit4::class)
class WeatherLegendTest {
    @get:Rule
    val compose = createComposeRule()

    private val deviceZone = TimeZone.getDefault()

    @After
    fun resetZone() = TimeZone.setDefault(deviceZone)

    private val frames = RadarFrames(
        listOf(RadarFrame("now", "2026-11-20T17:45:00Z"), RadarFrame("next", "2026-11-20T18:00:00Z", forecast = true)),
        now = "now",
        around = RadarAround(listOf(-12.0, 36.0, 32.0, 64.0)),
    )

    @Test
    fun largeRadarTimeLeavesRoomForAllEightRainColours() {
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.Locales(LocaleList("en-US"))) {
                CompositionLocalProvider(LocalDensity provides Density(1f, fontScale = 1.5f)) {
                    // A 600 dp window minus the 270 dp place panel and two 16 dp margins.
                    Box(Modifier.requiredWidth(298.dp)) {
                        OwmTheme(ThemeChoice.LIGHT) { RadarBar(RadarUi(frames), null, null, {}, {}, {}) }
                    }
                }
            }
        }
        val pixels = compose.onNodeWithContentDescription("Rain from light to heavy").captureToImage().toPixelMap()
        // Ignore the neutral labels and background. At density 1, allow at least 8 px per colour.
        val width = (0 until pixels.width).count { x ->
            val c = pixels[x, pixels.height / 2]
            maxOf(c.red, c.green, c.blue) - minOf(c.red, c.green, c.blue) > 0.2f
        }
        assertTrue("Rain gradient only $width dp wide", width >= 64)
    }

    @Test
    fun radarUsesTheMapClockAndSaysWhereTheForecastIs() {
        TimeZone.setDefault(TimeZone.getTimeZone("Europe/Berlin"))
        val london = LngLat(-0.12, 51.5)
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.Locales(LocaleList("en-US"))) {
                OwmTheme(ThemeChoice.LIGHT) {
                    Column {
                        RadarBar(RadarUi(frames, selected = "next"), null, london, {}, {}, {})
                        // a server that shows no more than the forecast's area
                        RadarBar(RadarUi(frames.copy(around = null), selected = "next"), null, london, {}, {}, {})
                        RadarBar(RadarUi(frames), null, london, {}, {}, {})
                    }
                }
            }
        }
        compose.onAllNodesWithText("central Europe only", substring = true, useUnmergedTree = true).assertCountEquals(1)
        val times = compose.onAllNodesWithTag("radarTime", useUnmergedTree = true).fetchSemanticsNodes()
        val now = times[2].config[SemanticsProperties.Text].single().text
        assertTrue(now, ("5:45" in now || "17:45" in now) && "local time" in now)
        val sliders = compose.onAllNodesWithTag("radarSlider", useUnmergedTree = true).fetchSemanticsNodes()
        assertEquals(now, sliders[2].config[SemanticsProperties.StateDescription])
        // playing from a measured frame to a forecast doesn't change the bar's height
        val bars = compose.onAllNodesWithTag("radarBar", useUnmergedTree = true).fetchSemanticsNodes()
        assertEquals(bars[0].size.height, bars[2].size.height)
    }

    @Test
    fun sensorOnlyLegendHasNoIndexScale() {
        val sensor = AirStation(id = "airgradient:42", monitorId = 42, lon = 44.5, lat = 40.2)
        compose.setContent {
            OwmTheme(ThemeChoice.LIGHT) {
                LegendSurface { AirScale(AirUi(stations = listOf(sensor)), null) }
            }
        }
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        compose.onAllNodesWithText(context.getString(R.string.airSensor), useUnmergedTree = true).assertCountEquals(1)
        compose.onAllNodesWithText(context.getString(R.string.airVeryGood), useUnmergedTree = true).assertCountEquals(0)
    }

    @Test
    fun darkLegendsDrawLightLabelsAndPlaybackIcon() {
        compose.setContent {
            OwmTheme(ThemeChoice.DARK) {
                Column {
                    LegendSurface { AirScale(AirUi(stations = emptyList()), null) }
                    RadarBar(RadarUi(frames), null, null, {}, {}, {})
                }
            }
        }
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        for (label in listOf(R.string.airVeryGood, R.string.radarLight)) {
            compose.onNodeWithText(context.getString(label), useUnmergedTree = true).assertLightForeground()
        }
        compose.onNodeWithContentDescription(context.getString(R.string.radarPlay), useUnmergedTree = true).assertLightForeground()
    }

    /** legend.json is the web app's: a new text there needs one here (`legendLabel`), a colour must be readable. */
    @Test
    fun everyExportedKeyHasATextAndColours() {
        val json = InstrumentationRegistry.getInstrumentation().targetContext.assets.open("style/legend.json").bufferedReader().use { it.readText() }
        for (item in parseLegends(json).values.flatMap { it.key.values.flatten() }) {
            assertNotNull(item.label, legendLabel(item.label))
            item.swatch.run { line + listOfNotNull(casing, dot, ring, box) }.forEach(::cssColor)
        }
    }

    private fun SemanticsNodeInteraction.assertLightForeground() {
        val pixels = captureToImage().toPixelMap()
        assertTrue("No light foreground on $this", (0 until pixels.height).any { y ->
            (0 until pixels.width).any { x -> pixels[x, y].luminance() > 0.5f }
        })
    }
}
