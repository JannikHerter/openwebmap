package org.openwebmap.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.data.BaseLayer
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.MapButtons
import org.openwebmap.app.ui.OwmTheme

/** The aerial photos' source note is shown whole: the licences require all of it. */
@RunWith(AndroidJUnit4::class)
class ImageryCreditTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun longSourceNoteIsNotCutOff() {
        // the longest note we serve (LGV Hamburg's wording), beside a neighbour's
        val note = "Imagery: Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung (LGV); " +
            "dl-de/by-2-0 · © GeoBasis-DE/LVermGeo SH/CC BY 4.0"
        compose.setContent {
            OwmTheme(ThemeChoice.LIGHT) {
                Box(Modifier.fillMaxSize()) {
                    MapButtons(
                        modifier = Modifier.align(Alignment.BottomEnd),
                        prefs = Prefs(serverUrl = "", baseLayer = BaseLayer.SATELLITE),
                        bearing = 0.0,
                        following = false,
                        showZoom = false,
                        onLocate = {},
                        onNorth = {},
                        onZoom = {},
                        onTraffic = {},
                        onBaseLayer = {},
                        imageryNote = note,
                    )
                }
            }
        }
        val node = compose.onNodeWithText(note).fetchSemanticsNode()
        val layouts = mutableListOf<TextLayoutResult>()
        node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
        assertFalse("source note cut off", layouts.single().hasVisualOverflow)
    }
}
