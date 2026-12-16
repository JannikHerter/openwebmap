package org.openwebmap.app

import android.graphics.Bitmap
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.Locales
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.About
import org.openwebmap.app.ui.OwmTheme
import java.io.File

@RunWith(AndroidJUnit4::class)
class AboutTest {
    @get:Rule
    val compose = createComposeRule()

    @Test fun german() = checkCredits("de", "Über")
    @Test fun english() = checkCredits("en", "About")
    @Test fun french() = checkCredits("fr", "À propos")
    @Test fun dutch() = checkCredits("nl", "Over")

    private fun checkCredits(language: String, title: String) {
        val scroll = ScrollState(0)
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.Locales(LocaleList(language))) {
                OwmTheme(ThemeChoice.LIGHT) {
                    Surface {
                        Column(Modifier.width(360.dp).verticalScroll(scroll)) { About() }
                    }
                }
            }
        }
        savePages(language, scroll)
        compose.onNodeWithText(title).assertExists()
        compose.onNodeWithText("©swisstopo").assertExists()
        val by = "https://creativecommons.org/licenses/by/4.0/"
        val dlBy = "https://www.govdata.de/dl-de/by-2-0"
        val dlZero = "https://www.govdata.de/dl-de/zero-2-0"
        val expected = mutableMapOf(
            "ACT " to "https://creativecommons.org/publicdomain/zero/1.0/",
            "BOSA" to by, "Österreichisches Adressregister" to by,
            "LGL" to dlBy, "LVermGeoRP" to dlBy, "GeoSN" to dlBy,
            "Geobasis NRW" to dlZero, "Geoportal Berlin" to dlZero,
            "Overture Maps Foundation" to "https://cdla.dev/permissive-2-0/",
            "Foursquare (" to "https://www.apache.org/licenses/LICENSE-2.0",
            "All the Places" to "https://creativecommons.org/publicdomain/zero/1.0/",
            "Overture Maps." to "https://opendatacommons.org/licenses/odbl/1-0/",
        )
        val layout = SemanticsActions.GetTextLayoutResult
        for (node in compose.onAllNodes(SemanticsMatcher.keyIsDefined(layout)).fetchSemanticsNodes()) {
            val results = mutableListOf<TextLayoutResult>()
            node.config[layout].action?.invoke(results)
            val result = results.single()
            val text = result.layoutInput.text
            // Compose recreates the paragraph at the available width for plain text.
            // A short heading can be narrower than that paragraph. Check the lines themselves.
            assertFalse("Clipped vertically in $language: $text", result.didOverflowHeight)
            for (line in 0 until result.lineCount) {
                val right = result.getLineRight(line)
                assertTrue("Clipped in $language ($right of ${result.size.width} px): $text", right <= result.size.width + 1f)
            }
            val provider = expected.keys.firstOrNull { it in text.text } ?: continue
            val url = expected.remove(provider)
            val links = text.getLinkAnnotations(0, text.length)
            assertTrue("Missing $url in $language: $text", links.any { (it.item as LinkAnnotation.Url).url == url })
        }
        assertTrue("Missing credits in $language: ${expected.keys}", expected.isEmpty())
    }

    private fun savePages(language: String, scroll: ScrollState) {
        // Keep the pages with the managed device's test report for visual review.
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        File(dir).mkdirs()
        var page = 0
        do {
            val image = compose.onNode(hasScrollAction()).captureToImage().asAndroidBitmap()
            File(dir, "about-$language-${page++}.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        } while (compose.runOnIdle { scroll.dispatchRawDelta(scroll.viewportSize * 0.9f) > 0f })
    }
}
