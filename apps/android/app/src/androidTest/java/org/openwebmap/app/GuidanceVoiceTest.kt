package org.openwebmap.app

import android.graphics.Bitmap
import android.speech.tts.Voice
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.ui.VoiceDialog
import java.io.File
import java.util.Locale

@RunWith(AndroidJUnit4::class)
class GuidanceVoiceTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun chooseAndTestThenLoseTheVoiceData() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val us = Voice("en-US-local", Locale.US, 300, 200, false, emptySet())
        val uk = Voice("en-GB-local", Locale.UK, 300, 200, false, emptySet())
        var voices by mutableStateOf(listOf(us, uk))
        var preferred by mutableStateOf<String?>(null)
        var tested: String? = null
        compose.setContent {
            OwmTheme(ThemeChoice.LIGHT) {
                VoiceDialog("English", voices, preferred, false,
                    onChoose = { preferred = it }, onTest = { tested = preferred }, onClose = {})
            }
        }
        compose.onNodeWithText(uk.name).performScrollTo().performClick()
        compose.onNodeWithText(uk.name).assertIsSelected()
        val test = compose.onNodeWithText(context.getString(R.string.voiceTest))
        test.performClick()
        assertEquals(uk.name, tested)
        capture("guidance-voice")
        compose.runOnIdle { voices = listOf(us) }
        compose.onNodeWithText(context.getString(R.string.voiceFallback)).assertIsDisplayed()
        compose.onNodeWithText(context.getString(R.string.voiceAutomatic)).assertIsSelected()
        compose.runOnIdle { voices = emptyList() }
        test.assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.noLocalVoice)).assertIsDisplayed()
        compose.onNodeWithText(context.getString(R.string.voiceSettings)).performScrollTo().assertIsDisplayed()
        capture("guidance-voice-missing")
    }

    private fun capture(name: String) {
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        File(dir).mkdirs()
        val image = compose.onNode(isDialog()).captureToImage().asAndroidBitmap()
        File(dir, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
