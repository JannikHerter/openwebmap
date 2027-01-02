package org.openwebmap.app.nav

import android.content.Context
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.data.Settings
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowTextToSpeech
import java.time.Duration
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
    fun `Samsung's voices with three-letter codes speak`() {
        val german = Voice("de-DE-SMTf00", Locale("deu", "DEU", "f00"), 400, 300, false, emptySet())
        val austrian = Voice("de-AT-SMTf00", Locale("deu", "AUT", "f00"), 500, 300, false, emptySet())
        ShadowTextToSpeech.addVoice(Voice("ru-RU-SMTf00", Locale("rus", "RUS", "f00"), 500, 300, false, emptySet()))
        ShadowTextToSpeech.addVoice(Voice("de-DE-SMTm00", Locale("deu", "DEU", "m00"), 500, 300, true, emptySet()))
        ShadowTextToSpeech.addVoice(austrian)
        ShadowTextToSpeech.addVoice(german)
        val speech = TtsVoice(context, { "de-DE" }) { null }
        speech.speak("Rechts abbiegen", interrupt = true)
        val engine = start()
        assertEquals(listOf(german, austrian), speech.choices.value)
        assertFalse(speech.unavailable.value)
        assertEquals(german, engine.currentVoice)
        assertEquals("Rechts abbiegen", engine.lastSpokenText)
        speech.release()
    }

    /** The engine of a new phone still downloads its voice when the first drive starts, and the
     * next instruction can be minutes away. */
    @Test
    fun `a voice installed between two instructions ends the warning`() {
        val speech = TtsVoice(context, { "en-US" }) { null }
        speech.speak("Head east", interrupt = true)
        val engine = start()
        assertTrue(speech.unavailable.value)
        ShadowTextToSpeech.addVoice(Voice("cloud", Locale.US, 400, 200, true, emptySet()))
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMinutes(1))
        assertTrue(speech.unavailable.value)
        val installed = Voice("local", Locale.US, 300, 200, false, emptySet())
        ShadowTextToSpeech.addVoice(installed)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMinutes(1))
        assertFalse(speech.unavailable.value)
        assertEquals(listOf(installed), speech.choices.value)
        // too old by now: only the next instruction is said
        assertNull(engine.lastSpokenText)
        assertEquals(Duration.ZERO, shadowOf(Looper.getMainLooper()).nextScheduledTaskTime)
        speech.release()
    }

    @Test
    fun `nothing asks the engine for a voice after the navigation`() {
        val speech = TtsVoice(context, { "en-US" }) { null }
        speech.prepare()
        start()
        assertTrue(speech.unavailable.value)
        speech.release()
        assertEquals(Duration.ZERO, shadowOf(Looper.getMainLooper()).nextScheduledTaskTime)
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
        speech.prepare()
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
