package org.openwebmap.app.nav

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.openwebmap.app.core.nav.Voice
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger

/**
 * Spoken directions with the phone's text-to-speech engine, as navigation guidance: other
 * audio (music, a podcast) is turned down while an instruction is spoken, and in a car the
 * head unit plays it on the guidance channel.
 *
 * Only voices that work on the device are used. A voice that needs the network would send
 * every instruction, street names included, to its maker (the web app has the same rule).
 */
class TtsVoice(private val context: Context, private val locale: () -> String) : Voice {
    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(attributes)
        .build()

    private var tts: TextToSpeech? = null
    private var ready = false
    private var spokenLocale: String? = null
    private var usable = false
    private val pending = ArrayList<Pair<String, Boolean>>()
    private val speaking = AtomicInteger(0)
    private var utterance = 0

    private val _unavailable = MutableStateFlow(false)

    /**
     * Nothing can be spoken: the engine didn't start, or it has no voice for the language that
     * runs on the device. The screens say so, as a driver would otherwise wait for a voice.
     */
    val unavailable: StateFlow<Boolean> = _unavailable.asStateFlow()

    override val isSpeaking: Boolean get() = speaking.get() > 0

    /** In alerts only the first report may be miles away. Check for an offline voice now,
     * without speaking or requesting audio focus, so the driver sees any warning in time. */
    fun prepare() {
        val engine = engine()
        if (ready) checkVoice(engine)
    }

    private fun engine(): TextToSpeech {
        tts?.let { return it }
        val created = TextToSpeech(context.applicationContext) { status ->
            ready = status == TextToSpeech.SUCCESS
            if (ready) {
                tts?.setAudioAttributes(attributes)
                tts?.setOnUtteranceProgressListener(listener)
                tts?.let(::checkVoice)
                val queued = ArrayList(pending)
                pending.clear()
                for ((text, interrupt) in queued) speak(text, interrupt)
            } else {
                pending.clear()
                _unavailable.value = true
            }
        }
        tts = created
        return created
    }

    private val listener = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) = Unit
        override fun onDone(utteranceId: String?) {
            // it speaks: an earlier sentence that failed is not the state of things
            _unavailable.value = false
            finished()
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) = failed()
        override fun onError(utteranceId: String?, errorCode: Int) = failed()
        override fun onStop(utteranceId: String?, interrupted: Boolean) = finished()
    }

    /** The engine could not say it (voice data missing after all, the engine died): tell the driver. */
    private fun failed() {
        _unavailable.value = true
        finished()
    }

    private fun notInstalled(voice: android.speech.tts.Voice): Boolean =
        voice.features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) == true

    private fun finished() {
        if (speaking.updateAndGet { maxOf(0, it - 1) } == 0) audio.abandonAudioFocusRequest(focus)
    }

    /** Picks a voice for the language that runs on the device; false if there is none. */
    private fun chooseVoice(engine: TextToSpeech, tag: String): Boolean {
        val wanted = Locale.forLanguageTag(tag)
        val result = engine.setLanguage(wanted)
        if (result == TextToSpeech.LANG_MISSING_DATA || result == TextToSpeech.LANG_NOT_SUPPORTED) return false
        val current = runCatching { engine.voice }.getOrNull()
        if (current != null && !current.isNetworkConnectionRequired && current.locale.language == wanted.language && !notInstalled(current)) return true
        val local = runCatching { engine.voices }.getOrNull().orEmpty()
            // not one whose data still has to be downloaded: it would stay silent
            .filter { !it.isNetworkConnectionRequired && it.locale.language == wanted.language && !notInstalled(it) }
            .sortedWith(compareByDescending<android.speech.tts.Voice> { it.locale.country == wanted.country }.thenByDescending { it.quality })
            .firstOrNull()
        // only a voice the engine itself says runs on the device: one we can't tell about
        // might send the street names away
        return local != null && engine.setVoice(local) == TextToSpeech.SUCCESS
    }

    private fun checkVoice(engine: TextToSpeech) {
        val tag = locale()
        if (tag != spokenLocale) {
            spokenLocale = tag
            usable = chooseVoice(engine, tag)
            _unavailable.value = !usable
        }
    }

    override fun speak(text: String, interrupt: Boolean) {
        val engine = engine()
        if (!ready) {
            // the engine is still starting: the newest instruction is the one worth saying
            if (interrupt) pending.clear()
            pending += text to interrupt
            return
        }
        checkVoice(engine)
        if (!usable) return
        audio.requestAudioFocus(focus)
        speaking.incrementAndGet()
        val id = "owm-${utterance++}"
        val queue = if (interrupt) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
        if (engine.speak(text, queue, Bundle(), id) != TextToSpeech.SUCCESS) finished()
    }

    override fun stop() {
        pending.clear()
        tts?.stop()
        speaking.set(0)
        audio.abandonAudioFocusRequest(focus)
    }

    /** Frees the engine (navigation ended); the next instruction starts it again. */
    fun release() {
        stop()
        tts?.shutdown()
        tts = null
        ready = false
        spokenLocale = null
        _unavailable.value = false
    }
}
