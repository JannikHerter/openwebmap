package org.openwebmap.app.ui

import android.content.Context
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Locale

internal fun localVoice(voices: Set<Voice>, locale: Locale): Voice? = voices
    .filter {
        it.locale.language == locale.language && !it.isNetworkConnectionRequired &&
            it.features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) != true
    }
    .maxWithOrNull(compareBy<Voice> { it.locale.country == locale.country }.thenBy { it.quality })

/** One tap owns one TTS client. Switching rows or leaving the dialog cancels the caller,
 * including while the engine is starting. Never use navigation's queue, settings or audio channel. */
internal suspend fun speakPlace(context: Context, locale: Locale, text: String): Boolean {
    val ready = CompletableDeferred<Int>()
    val engine = try {
        TextToSpeech(context.applicationContext) { ready.complete(it) }
    } catch (_: RuntimeException) {
        return false
    }
    try {
        if (withTimeoutOrNull(10_000) { ready.await() } != TextToSpeech.SUCCESS) return false
        val voice = localVoice(engine.voices.orEmpty(), locale) ?: return false
        if (engine.setVoice(voice) != TextToSpeech.SUCCESS || engine.voice?.name != voice.name) return false
        val done = CompletableDeferred<Boolean>()
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) = Unit
            override fun onDone(utteranceId: String?) { done.complete(true) }
            override fun onStop(utteranceId: String?, interrupted: Boolean) { done.complete(false) }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) { done.complete(false) }
        })
        if (engine.speak(text, TextToSpeech.QUEUE_ADD, null, "place") != TextToSpeech.SUCCESS) return false
        return withTimeoutOrNull(60_000) { done.await() } ?: false
    } catch (e: CancellationException) {
        throw e
    } catch (_: RuntimeException) {
        return false
    } finally {
        engine.stop()
        engine.shutdown()
    }
}
