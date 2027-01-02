package org.openwebmap.app.nav

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice as EngineVoice
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.openwebmap.app.core.nav.Voice
import org.openwebmap.app.core.text.voiceLocale
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger

/** How long after a look without a voice the engine is asked again. It answers on the main
 * thread, in 10 to 30 ms on an emulator. */
private const val LOOK_AGAIN_MS = 5_000L

private fun EngineVoice.installedFor(wanted: Locale): Boolean =
    voiceLocale(locale).language == voiceLocale(wanted).language && !isNetworkConnectionRequired &&
        features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) != true

/** Automatic prefers the app's region, then quality. The engine returns an unordered set. */
internal fun offlineVoices(voices: Collection<EngineVoice>, wanted: Locale): List<EngineVoice> =
    voices.filter { it.installedFor(wanted) }
        .sortedWith(compareByDescending<EngineVoice> { voiceLocale(it.locale).country == wanted.country }
            .thenByDescending { it.quality }.thenBy { it.name })

internal fun List<EngineVoice>.chosenVoice(preferred: String?): EngineVoice? =
    firstOrNull { it.name == preferred } ?: firstOrNull()

/**
 * Spoken directions with the phone's text-to-speech engine, as navigation guidance: other
 * audio (music, a podcast) is turned down while an instruction is spoken, and in a car the
 * head unit plays it on the guidance channel.
 *
 * Only voices that work on the device are used. A voice that needs the network would send
 * every instruction, street names included, to its maker (the web app has the same rule).
 */
class TtsVoice(
    private val context: Context,
    private val locale: () -> String,
    private val preferred: () -> String?,
) : Voice {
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
    private var loadedLocale: String? = null
    private var selected: EngineVoice? = null
    private val _choices = MutableStateFlow<List<EngineVoice>?>(null)
    val choices = _choices.asStateFlow()
    private val pending = ArrayList<Pair<String, Boolean>>()
    private val speaking = AtomicInteger(0)
    private var utterance = 0
    private val main = Handler(Looper.getMainLooper())
    private val lookAgain = Runnable { tts?.let(::checkVoice) }

    private val _unavailable = MutableStateFlow(false)

    /**
     * Nothing can be spoken: the engine didn't start, or it has no voice for the language that
     * runs on the device. The screens say so, as a driver would otherwise wait for a voice.
     */
    val unavailable: StateFlow<Boolean> = _unavailable.asStateFlow()

    override val isSpeaking: Boolean get() = speaking.get() > 0

    /** Finds the offline voices without speaking or requesting audio focus: for the settings
     * dialog, and in alerts only, where the first report may be miles away, so the driver sees
     * any warning in time. */
    fun prepare() {
        val engine = engine()
        if (ready) checkVoice(engine)
    }

    private fun engine(): TextToSpeech {
        tts?.let { return it }
        lateinit var created: TextToSpeech
        created = TextToSpeech(context.applicationContext) { status ->
            // Init may fail in the constructor, or finish after the dialog was dismissed.
            main.post {
                if (tts !== created) return@post
                ready = status == TextToSpeech.SUCCESS
                if (ready) {
                    created.setAudioAttributes(attributes)
                    created.setOnUtteranceProgressListener(listener)
                    checkVoice(created)
                    val queued = ArrayList(pending)
                    pending.clear()
                    for ((text, interrupt) in queued) speak(text, interrupt)
                } else {
                    pending.clear()
                    _choices.value = emptyList()
                    _unavailable.value = true
                }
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

    private fun finished() {
        if (speaking.updateAndGet { maxOf(0, it - 1) } == 0) audio.abandonAudioFocusRequest(focus)
    }

    private fun refreshChoices(engine: TextToSpeech) {
        val tag = locale()
        // The driver may have installed a voice after seeing the warning.
        if (tag == loadedLocale && !_choices.value.isNullOrEmpty()) return
        loadedLocale = tag
        selected = null
        // setLanguage can trigger a download. Inspect the installed voices first.
        val voices = runCatching { engine.voices }.getOrNull().orEmpty()
        _choices.value = offlineVoices(voices, Locale.forLanguageTag(tag))
    }

    private fun chooseVoice(engine: TextToSpeech): Boolean {
        refreshChoices(engine)
        val choice = _choices.value.orEmpty().chosenVoice(preferred()) ?: return false
        if (choice != selected) {
            if (engine.setVoice(choice) != TextToSpeech.SUCCESS) return false
            selected = choice
        }
        // Never hand text to an unknown voice, even if the engine reported success.
        val active = runCatching { engine.voice }.getOrNull() ?: return false
        return active.name == choice.name && active.installedFor(choice.locale)
    }

    /** Without a voice it looks again by itself until there is one or the engine is freed: a new
     * phone may still be downloading its voice, the next instruction can be minutes away, and
     * engines don't reliably announce an installed voice. */
    private fun checkVoice(engine: TextToSpeech): Boolean {
        val found = chooseVoice(engine)
        _unavailable.value = !found
        main.removeCallbacks(lookAgain)
        if (!found) main.postDelayed(lookAgain, LOOK_AGAIN_MS)
        return found
    }

    override fun speak(text: String, interrupt: Boolean) {
        val engine = engine()
        if (!ready) {
            if (_choices.value != null) return // init failed
            // the engine is still starting: the newest instruction is the one worth saying
            if (interrupt) pending.clear()
            pending += text to interrupt
            return
        }
        if (!checkVoice(engine)) return
        audio.requestAudioFocus(focus)
        speaking.incrementAndGet()
        val id = "owm-${utterance++}"
        val queue = if (interrupt) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
        if (engine.speak(text, queue, Bundle(), id) != TextToSpeech.SUCCESS) failed()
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
        main.removeCallbacks(lookAgain)
        tts?.shutdown()
        tts = null
        ready = false
        loadedLocale = null
        selected = null
        _choices.value = null
        _unavailable.value = false
    }
}
