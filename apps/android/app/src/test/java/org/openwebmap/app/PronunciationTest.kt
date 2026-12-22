package org.openwebmap.app

import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.awaitCancellation
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.PlaceContact
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceAddr
import org.openwebmap.app.ui.PronunciationAction
import org.openwebmap.app.ui.localVoice
import java.util.Locale

@RunWith(AndroidJUnit4::class)
class PronunciationTest {
    @get:Rule
    val compose = createComposeRule()

    private val dutch = Locale.forLanguageTag("nl-NL")

    @Test
    fun onlyInstalledOfflineVoicesInTheRightLanguageQualify() {
        val unsuitable = setOf(
            Voice("network", dutch, 400, 200, true, emptySet()),
            Voice("missing", dutch, 400, 200, false, setOf(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)),
            Voice("english", Locale.US, 400, 200, false, emptySet()),
        )
        assertNull(localVoice(unsuitable, dutch))
        val local = Voice("local", dutch, 200, 200, false, emptySet())
        assertEquals(local, localVoice(unsuitable + local, dutch))
    }

    @Test
    fun nameAndAddressCanBeSwitchedStoppedAndDismissed() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val museum = Place(
            "W29989787", "Rijksmuseum", LngLat(4.8850395, 52.3598431), kind = "house", country = "nl",
            addr = PlaceAddr(street = "Paulus Potterstraat", city = "Amsterdam"),
        )
        val address = "Museumstraat 1"
        val speaking = mutableListOf<String>()
        var available = true
        compose.setContent {
            PronunciationAction(museum, PlaceContact("Museumstraat 1", "1071XX"), Locale.ENGLISH) { _, locale, text ->
                assertEquals(dutch, locale)
                if (!available) return@PronunciationAction false
                speaking.add(text)
                try {
                    awaitCancellation()
                } finally {
                    speaking.remove(text)
                }
            }
        }
        compose.onNodeWithContentDescription(context.getString(R.string.placePronunciation, "Dutch")).performClick()
        compose.onNodeWithText(museum.name).performClick()
        compose.runOnIdle { assertEquals(listOf(museum.name), speaking) }
        compose.onNodeWithText(address).performClick()
        compose.runOnIdle { assertEquals(listOf(address), speaking) }
        compose.onNodeWithText(context.getString(R.string.stopPronunciation)).performClick()
        compose.runOnIdle {
            assertEquals(emptyList<String>(), speaking)
            available = false
        }
        compose.onNodeWithText(museum.name).performClick()
        compose.onNodeWithText(context.getString(R.string.placeVoiceError)).assertExists()
        compose.runOnIdle { available = true }
        compose.onNodeWithText(museum.name).performClick()
        compose.onNodeWithText(context.getString(R.string.close)).performClick()
        compose.runOnIdle { assertEquals(emptyList<String>(), speaking) }
    }
}
