package org.openwebmap.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.core.app.ApplicationProvider
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.ImageryNote
import org.openwebmap.app.data.BaseLayer
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.MapButtons
import org.openwebmap.app.ui.OwmTheme

/**
 * The aerial photos' source note is shown whole, on the map and behind the ⓘ button: the licences
 * require all of it, and a link to the licences it names (CC BY, Datenlizenz Deutschland).
 */
@RunWith(AndroidJUnit4::class)
class ImageryCreditTest {
    @get:Rule
    val compose = createComposeRule()

    // the longest note we serve (LGV Hamburg's wording), beside a neighbour's
    private val hamburg = "Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung (LGV); dl-de/by-2-0"
    private val note = "Imagery: $hamburg · © GeoBasis-DE/LVermGeo SH/CC BY 4.0"

    @Test
    fun longSourceNoteIsNotCutOff() {
        showNote()
        val node = compose.onNodeWithText(note).fetchSemanticsNode()
        val layouts = mutableListOf<TextLayoutResult>()
        node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
        assertFalse("source note cut off", layouts.single().hasVisualOverflow)
        compose.onNodeWithTag("mapCredits").assertWidthIsEqualTo(48.dp)
    }

    @Test
    fun licenceNamesLinkToTheLicences() {
        showNote()
        val text = compose.onNodeWithText(note).fetchSemanticsNode().config[SemanticsProperties.Text].single()
        val links = text.getLinkAnnotations(0, text.length).map { text.substring(it.start, it.end) to (it.item as LinkAnnotation.Url).url }
        assertEquals(
            listOf(
                "dl-de/by-2-0" to "https://www.govdata.de/dl-de/by-2-0",
                "CC BY 4.0" to "https://creativecommons.org/licenses/by/4.0/",
            ),
            links,
        )
    }

    @Test
    fun creditMovesBehindTheButtonOnceSeen() {
        showNote()
        // the layers' sheet covers it: that time doesn't count
        compose.onNodeWithContentDescription(ApplicationProvider.getApplicationContext<OwmApp>().getString(R.string.layers)).performClick()
        compose.onNodeWithTag("layersSheet").assertIsDisplayed()
        compose.mainClock.advanceTimeBy(6_000)
        Espresso.pressBack()
        compose.onNodeWithTag("layersSheet").assertDoesNotExist()
        compose.onNodeWithTag("imageryCredit").assertIsDisplayed()

        // (the window takes a moment to have the focus back: no fixed advance of the clock)
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("imageryCredit").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("mapCredits").performClick()
        compose.onNodeWithTag("imageryCreditInView").assertIsDisplayed().assertTextEquals(note)
    }

    private fun showNote() {
        compose.setContent {
            var seen by remember { mutableStateOf(false) }
            OwmTheme(ThemeChoice.LIGHT) {
                Box(Modifier.fillMaxSize()) {
                    MapButtons(
                        // 600 dp window minus the side panel and map padding.
                        modifier = Modifier.align(Alignment.BottomEnd).widthIn(max = 298.dp),
                        prefs = Prefs(serverUrl = "", baseLayer = BaseLayer.SATELLITE),
                        bearing = 0.0,
                        following = false,
                        showZoom = false,
                        onLocate = {},
                        onNorth = {},
                        onZoom = {},
                        onTraffic = {},
                        onBaseLayer = {},
                        imagery = ImageryNote.Credit(listOf(hamburg, "© GeoBasis-DE/LVermGeo SH/CC BY 4.0")),
                        imageryCreditShown = !seen,
                        onImageryCreditSeen = { seen = true },
                    )
                }
            }
        }
    }
}
