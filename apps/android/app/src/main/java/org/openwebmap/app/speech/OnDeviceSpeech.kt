package org.openwebmap.app.speech

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Locale
import kotlin.coroutines.resume

/** The recogniser is a service of the phone. One that doesn't answer has no language for us. */
private const val SUPPORT_TIMEOUT_MS = 5_000L

/** A microphone that brings no sound (seen on an emulator) would otherwise be waited for forever. */
private const val START_TIMEOUT_MS = 10_000L

/**
 * Android's on-device recogniser, never the ordinary one (`createSpeechRecognizer`), which may
 * stream the microphone to its maker. Android's compatibility rules (CDD 9.8.6) describe this one
 * as working "without involving the network".
 *
 * From Android 13. Android 12 has it too, but can't say which languages are installed: a button
 * there could fail for everyone whose language is missing (docs/android.md#search-by-voice).
 *
 * The app's own spoken directions must not be written down: [hush] ends the one being spoken when
 * listening starts, and listening ends with the next of the [directions].
 */
class OnDeviceSpeech(
    private val context: Context,
    private val hush: () -> Unit = {},
    private val directions: Flow<Unit> = emptyFlow(),
) : SpeechInput {
    override suspend fun supportFor(wanted: Locale): SpeechSupport {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return SpeechSupport.None
        if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) return SpeechSupport.None
        val support = support(wanted.toLanguageTag())
        // An on-device recogniser is expected to list no online languages. One that does could
        // send speech away.
        if (support == null || support.onlineLanguages.isNotEmpty()) return SpeechSupport.None
        return nearestLanguage(support.installedOnDeviceLanguages, wanted)?.let(SpeechSupport::Ready)
            ?: nearestLanguage(support.pendingOnDeviceLanguages, wanted)?.let(SpeechSupport::Downloading)
            ?: nearestLanguage(support.supportedOnDeviceLanguages, wanted)?.let(SpeechSupport::Downloadable)
            ?: SpeechSupport.None
    }

    override suspend fun download(language: String) {
        // (the recogniser takes its orders one after the other: once it says what it supports, it has
        // this one too, and can be let go of)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) support(language) { it.triggerModelDownload(request(language)) }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private suspend fun support(language: String, first: (SpeechRecognizer) -> Unit = {}): RecognitionSupport? = withContext(Dispatchers.Main) {
        if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) return@withContext null
        val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        try {
            first(recognizer)
            withTimeoutOrNull(SUPPORT_TIMEOUT_MS) { ask(recognizer, language) }
        } finally {
            recognizer.destroy()
        }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private suspend fun ask(recognizer: SpeechRecognizer, language: String): RecognitionSupport? =
        suspendCancellableCoroutine { answer ->
            val callback = object : RecognitionSupportCallback {
                override fun onSupportResult(support: RecognitionSupport) {
                    if (answer.isActive) answer.resume(support)
                }

                override fun onError(error: Int) {
                    if (answer.isActive) answer.resume(null)
                }
            }
            recognizer.checkRecognitionSupport(request(language), context.mainExecutor, callback)
        }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun request(language: String) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_WEB_SEARCH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
        .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        // the name of a place is no swear word, whatever it sounds like
        .putExtra(RecognizerIntent.EXTRA_MASK_OFFENSIVE_WORDS, false)

    override fun listen(language: String): Flow<Heard> = callbackFlow {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || !SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
            trySend(Heard.Failed)
            close()
            return@callbackFlow
        }
        fun end(last: Heard) {
            trySend(last)
            close()
        }
        // music pauses meanwhile, or it would be written down too
        val audio = context.getSystemService(AudioManager::class.java)
        val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).build())
            .build()
        val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        val started = launch {
            delay(START_TIMEOUT_MS)
            end(Heard.Failed)
        }
        val direction = launch { directions.collect { end(Heard.Nothing) } }
        recognizer.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                started.cancel()
                trySend(Heard.Ready)
            }

            override fun onPartialResults(partialResults: Bundle?) {
                words(partialResults)?.let { trySend(Heard.Words(it, final = false)) }
            }

            override fun onResults(results: Bundle?) = end(words(results)?.let { Heard.Words(it, final = true) } ?: Heard.Nothing)

            override fun onError(error: Int) = end(
                if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) Heard.Nothing else Heard.Failed,
            )

            override fun onBeginningOfSpeech() = Unit
            override fun onRmsChanged(rmsdB: Float) = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() = Unit
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })
        hush()
        audio.requestAudioFocus(focus)
        recognizer.startListening(request(language))
        awaitClose {
            started.cancel()
            direction.cancel()
            recognizer.destroy()
            audio.abandonAudioFocusRequest(focus)
        }
    }.flowOn(Dispatchers.Main)

    private fun words(results: Bundle?): String? =
        results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()?.ifEmpty { null }
}
