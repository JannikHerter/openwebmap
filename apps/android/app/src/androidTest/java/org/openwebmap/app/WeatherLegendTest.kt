package org.openwebmap.app

import androidx.compose.foundation.layout.Column
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.RadarFrame
import org.openwebmap.app.core.api.RadarFrames
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.AirLegend
import org.openwebmap.app.ui.AirUi
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.ui.RadarBar
import org.openwebmap.app.ui.RadarUi

@RunWith(AndroidJUnit4::class)
class WeatherLegendTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun darkLegendsDrawLightLabelsAndPlaybackIcon() {
        val frames = RadarFrames(listOf(RadarFrame("now"), RadarFrame("next")), now = "now")
        compose.setContent {
            OwmTheme(ThemeChoice.DARK) {
                Column {
                    AirLegend(AirUi(stations = emptyList())) {}
                    RadarBar(RadarUi(frames), {}, {}, {})
                }
            }
        }
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        for (label in listOf(R.string.airVeryGood, R.string.radarLight)) {
            compose.onNodeWithText(context.getString(label), useUnmergedTree = true).assertLightForeground()
        }
        compose.onNodeWithContentDescription(context.getString(R.string.radarPlay), useUnmergedTree = true).assertLightForeground()
    }

    private fun SemanticsNodeInteraction.assertLightForeground() {
        val pixels = captureToImage().toPixelMap()
        assertTrue("No light foreground on $this", (0 until pixels.height).any { y ->
            (0 until pixels.width).any { x -> pixels[x, y].luminance() > 0.5f }
        })
    }
}
