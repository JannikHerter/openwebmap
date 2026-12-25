package org.openwebmap.app.speech

import kotlinx.coroutines.flow.Flow
import java.util.Locale

/** What listening has brought. The flow ends after the last words, [Nothing] or [Failed]. */
sealed interface Heard {
    /** The microphone is open: speak now. */
    data object Ready : Heard

    /** Everything understood so far, not only what is new. */
    data class Words(val text: String, val final: Boolean) : Heard

    /** It ended without last words: silence, or a spoken direction came. */
    data object Nothing : Heard

    data object Failed : Heard
}

/** Whether this phone can turn someone's language into text by itself. */
sealed interface SpeechSupport {
    data object None : SpeechSupport

    /** The recogniser knows the [language], but it has to be downloaded first. */
    data class Downloadable(val language: String) : SpeechSupport

    data class Downloading(val language: String) : SpeechSupport

    data class Ready(val language: String) : SpeechSupport
}

/** Speech to text on this phone ([OnDeviceSpeech]). The UI tests put their own in its place. */
interface SpeechInput {
    suspend fun supportFor(wanted: Locale): SpeechSupport

    /** Asks the phone to download a [SpeechSupport.Downloadable] language. Only after the user's yes. */
    suspend fun download(language: String)

    /** Listens once, from collecting until the end. Cancelling closes the microphone. Needs RECORD_AUDIO. */
    fun listen(language: String): Flow<Heard>
}

/**
 * The language of [tags] nearest to [wanted]: the same country's if it is there (an Austrian's
 * "de-AT"), else any of the language. The tags come from the phone's recogniser.
 */
internal fun nearestLanguage(tags: List<String>, wanted: Locale): String? {
    val same = tags.filter { Locale.forLanguageTag(it).language == wanted.language }
    return same.firstOrNull { Locale.forLanguageTag(it).country == wanted.country } ?: same.firstOrNull()
}
