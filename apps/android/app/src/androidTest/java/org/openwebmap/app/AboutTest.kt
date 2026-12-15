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
        compose.onNodeWithText(title).assertExists()
        compose.onNodeWithText("©swisstopo").assertExists()
        val links = mutableSetOf<String>()
        val layout = SemanticsActions.GetTextLayoutResult
        for (node in compose.onAllNodes(SemanticsMatcher.keyIsDefined(layout)).fetchSemanticsNodes()) {
            val results = mutableListOf<TextLayoutResult>()
            node.config[layout].action?.invoke(results)
            val result = results.single()
            val text = result.layoutInput.text
            assertFalse("Clipped in $language: $text", result.hasVisualOverflow)
            for (link in text.getLinkAnnotations(0, text.length)) links.add((link.item as LinkAnnotation.Url).url)
        }
        assertTrue("Missing licence links in $language: $links", links.containsAll(listOf(
            "https://creativecommons.org/publicdomain/zero/1.0/",
            "https://creativecommons.org/licenses/by/4.0/",
            "https://www.govdata.de/dl-de/by-2-0",
            "https://www.govdata.de/dl-de/zero-2-0",
        )))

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
