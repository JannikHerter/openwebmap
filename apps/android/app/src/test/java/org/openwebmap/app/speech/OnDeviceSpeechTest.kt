package org.openwebmap.app.speech

import android.content.Context
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Looper
import android.speech.RecognitionSupport
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSpeechRecognizer
import java.util.Locale
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
class OnDeviceSpeechTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val speech = OnDeviceSpeech(context)
    private val scope = CoroutineScope(Dispatchers.Main)
    private val main = shadowOf(Looper.getMainLooper())
    private val phones get() = shadowOf(ShadowSpeechRecognizer.getLatestSpeechRecognizer())

    @Before
    fun aPhoneWithARecogniser() {
        shadowOf(context.packageManager).setSystemFeature(PackageManager.FEATURE_MICROPHONE, true)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
    }

    private fun support(installed: List<String>, online: List<String> = emptyList()) = RecognitionSupport.Builder()
        .setInstalledOnDeviceLanguages(installed)
        .setSupportedOnDeviceLanguages(listOf("de-DE", "nl-NL"))
        .setPendingOnDeviceLanguages(emptyList())
        .setOnlineLanguages(online)
        .build()

    private fun supported(answer: () -> Unit): SpeechSupport {
        val support = scope.async { speech.supportFor(Locale.GERMANY) }
        main.idle()
        answer()
        main.idle()
        assertTrue("the recogniser is let go of", phones.isDestroyed)
        return support.now()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private fun <T> Deferred<T>.now(): T = getCompleted()

    @Test
    fun `a language is ready only when it is installed and the recogniser stays offline`() {
        assertEquals(SpeechSupport.Ready("de-DE"), supported { phones.triggerSupportResult(support(listOf("en-US", "de-DE"))) })
        assertEquals(SpeechSupport.Downloadable("de-DE"), supported { phones.triggerSupportResult(support(listOf("en-US"))) })
        assertEquals(SpeechSupport.None, supported { phones.triggerSupportResult(support(listOf("de-DE"), online = listOf("de-DE"))) })
        assertEquals(SpeechSupport.None, supported { phones.triggerSupportError(SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT) })
        // no answer at all
        assertEquals(SpeechSupport.None, supported { main.idleFor(1, TimeUnit.MINUTES) })
        assertNull("asking downloads nothing", phones.latestModelDownloadIntent)
    }

    @Test
    fun `a download is ordered before the recogniser is let go of`() {
        scope.launch { speech.download("de-DE") }
        main.idle()
        assertEquals("de-DE", phones.latestModelDownloadIntent!!.getStringExtra(RecognizerIntent.EXTRA_LANGUAGE))
        assertFalse(phones.isDestroyed)
        phones.triggerSupportResult(support(emptyList()))
        main.idle()
        assertTrue(phones.isDestroyed)
    }

    @Test
    @Config(sdk = [32])
    fun `Android 12 can't say what is installed, so there is no voice search`() {
        val support = scope.async { speech.supportFor(Locale.GERMANY) }
        main.idle()
        assertEquals(SpeechSupport.None, support.now())
        assertNull(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
    }

    @Test
    fun `an Austrian gets Austrian German where it is installed, else another German`() {
        val austrian = Locale.forLanguageTag("de-AT")
        assertEquals("de-AT", nearestLanguage(listOf("en-US", "de-DE", "de-AT"), austrian))
        assertEquals("de-DE", nearestLanguage(listOf("en-US", "de-DE"), austrian))
        assertNull(nearestLanguage(listOf("en-US"), austrian))
    }

    private fun words(text: String) = Bundle().apply { putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf(text)) }

    @Test
    fun `listening ends with the last words, and stopping closes the microphone`() {
        val heard = ArrayList<Heard>()
        val job = scope.launch { speech.listen("de-DE").collect(heard::add) }
        main.idle()
        assertEquals("de-DE", phones.lastRecognizerIntent.getStringExtra(RecognizerIntent.EXTRA_LANGUAGE))
        phones.triggerOnReadyForSpeech(Bundle())
        phones.triggerOnPartialResults(words(""))
        phones.triggerOnPartialResults(words("Rudolf"))
        main.idle()
        assertFalse(phones.isDestroyed)
        phones.triggerOnResults(words("Rudolfplatz"))
        main.idle()
        assertEquals(listOf(Heard.Ready, Heard.Words("Rudolf", final = false), Heard.Words("Rudolfplatz", final = true)), heard)
        assertTrue(phones.isDestroyed && job.isCompleted)

        val stopped = scope.launch { speech.listen("de-DE").collect { } }
        main.idle()
        assertFalse(phones.isDestroyed)
        stopped.cancel()
        main.idle()
        assertTrue(phones.isDestroyed)
    }

    @Test
    fun `a microphone that never opens is given up`() {
        val heard = ArrayList<Heard>()
        scope.launch { speech.listen("de-DE").collect(heard::add) }
        main.idleFor(1, TimeUnit.MINUTES)
        assertEquals(listOf(Heard.Failed), heard)
        assertTrue(phones.isDestroyed)
        // … and one that did isn't: the recogniser itself says when the silence is long enough
        heard.clear()
        scope.launch { speech.listen("de-DE").collect(heard::add) }
        main.idle()
        phones.triggerOnReadyForSpeech(Bundle())
        main.idleFor(1, TimeUnit.MINUTES)
        assertEquals(listOf(Heard.Ready), heard)
    }

    @Test
    fun `a spoken direction and the microphone are never on together`() {
        var hushed = 0
        val directions = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val heard = ArrayList<Heard>()
        val job = scope.launch { OnDeviceSpeech(context, { hushed++ }, directions).listen("de-DE").collect(heard::add) }
        main.idle()
        assertEquals(1, hushed)
        assertFalse(phones.isDestroyed)
        directions.tryEmit(Unit)
        main.idle()
        assertEquals(listOf(Heard.Nothing), heard)
        assertTrue(phones.isDestroyed && job.isCompleted)
    }

    @Test
    fun `silence is no failure`() {
        for ((error, end) in listOf(
            SpeechRecognizer.ERROR_NO_MATCH to Heard.Nothing,
            SpeechRecognizer.ERROR_SPEECH_TIMEOUT to Heard.Nothing,
            SpeechRecognizer.ERROR_AUDIO to Heard.Failed,
        )) {
            val heard = ArrayList<Heard>()
            scope.launch { speech.listen("de-DE").collect(heard::add) }
            main.idle()
            phones.triggerOnError(error)
            main.idle()
            assertEquals(listOf(end), heard)
        }
    }
}
