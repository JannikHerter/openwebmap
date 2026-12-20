package org.openwebmap.app.nav

import android.content.Context
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.data.Settings
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowTextToSpeech
import java.util.Locale

@RunWith(RobolectricTestRunner::class)
class TtsVoiceTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    private fun start(): ShadowTextToSpeech {
        val engine = shadowOf(ShadowTextToSpeech.getLastTextToSpeechInstance())
        engine.onInitListener.onInit(TextToSpeech.SUCCESS)
        shadowOf(Looper.getMainLooper()).idle()
        return engine
    }

    @Test
    fun `only installed voices for the guidance language can receive text`() {
        ShadowTextToSpeech.addVoice(Voice("cloud", Locale.US, 400, 200, true, emptySet()))
        ShadowTextToSpeech.addVoice(Voice("missing", Locale.US, 400, 200, false, setOf(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)))
        ShadowTextToSpeech.addVoice(Voice("other", Locale.GERMANY, 400, 200, false, emptySet()))
        val speech = TtsVoice(context, { "en-US" }) { "cloud" }
        speech.speak("Private street", interrupt = true)
        val engine = start()
        assertTrue(speech.choices.value!!.isEmpty())
        assertTrue(speech.unavailable.value)
        assertNull(engine.lastSpokenText)
        val installed = Voice("local", Locale.US, 300, 200, false, emptySet())
        ShadowTextToSpeech.addVoice(installed)
        speech.speak("Next street", interrupt = true)
        assertEquals(installed, engine.currentVoice)
        assertEquals("Next street", engine.lastSpokenText)
        speech.release()
    }

    @Test
    fun `saved selection overrides region and falls back safely when the language changes`() {
        val us = Voice("us", Locale.US, 300, 200, false, emptySet())
        val uk = Voice("uk", Locale.UK, 400, 200, false, emptySet())
        val de = Voice("de", Locale.GERMANY, 300, 200, false, emptySet())
        for (voice in listOf(uk, de, us)) ShadowTextToSpeech.addVoice(voice)
        Settings(context).update { it.copy(guidanceVoice = uk.name) }
        val settings = Settings(context)
        var tag = "en-US"
        val speech = TtsVoice(context, { tag }) { settings.prefs.value.guidanceVoice }
        speech.loadVoices()
        val engine = start()
        assertEquals(listOf(us, uk), speech.choices.value)
        assertNull(engine.lastSpokenText)
        speech.speak("Turn right", interrupt = true)
        assertEquals(uk, engine.currentVoice)
        assertEquals("Turn right", engine.lastSpokenText)
        settings.update { it.copy(guidanceVoice = null) }
        speech.speak("Continue", interrupt = true)
        assertEquals(us, engine.currentVoice)
        settings.update { it.copy(guidanceVoice = uk.name) }
        tag = "de-DE"
        speech.speak("Rechts abbiegen", interrupt = true)
        assertEquals(de, engine.currentVoice)
        assertEquals("Rechts abbiegen", engine.lastSpokenText)
        speech.release()
        assertTrue(engine.isShutdown)
    }
}
