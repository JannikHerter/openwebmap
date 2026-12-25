package org.openwebmap.app.data

import android.annotation.SuppressLint
import android.content.Context
import androidx.core.content.edit
import org.openwebmap.app.core.api.MAX_REVIEW_KEYS
import org.openwebmap.app.core.api.ReviewKey
import org.openwebmap.app.core.api.StoredReviewKey
import org.openwebmap.app.core.api.newReviewKey
import org.openwebmap.app.core.api.parseReviewKeys
import org.openwebmap.app.core.api.reviewKeyBackup
import org.openwebmap.app.core.api.signingKey
import org.openwebmap.app.core.api.withRated
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.PrivateKey
import java.security.interfaces.ECPublicKey

/** The keys that can change reviews here. */
data class OwnKeys(
    /** What reviews call them (`kid`). */
    val kids: Set<String> = emptySet(),
    val canBackUp: Boolean = false,
    /** One was made in the Android keystore and can't leave the phone. */
    val bound: Boolean = false,
)

/**
 * The phone's keys for open reviews (web: place/reviewKeys.ts): whoever has the key that signed a
 * review can edit and delete it. The first one, made here for the first review, signs new ones;
 * the others came from a backup and change what they signed. Reviews written with a key can be told
 * apart from others' but carry no name unless one is given.
 *
 * Until December 2026 the key was made in the Android keystore, which never lets a key out: no
 * backup, and a new phone could change nothing. Such a key still changes what it signed. New ones
 * are in the app's private files, as in the browser: they protect reviews, not secrets.
 *
 * Also the name shown with reviews, as last typed, and which places were rated here (web:
 * ratings.ts).
 */
class ReviewKeys(context: Context) {
    private val prefs = context.getSharedPreferences("reviews", Context.MODE_PRIVATE)
    /** A file of its own: it moves to a new phone (data_extraction_rules.xml). */
    private val keyFile = context.getSharedPreferences("review-keys", Context.MODE_PRIVATE)

    var nickname: String
        get() = prefs.getString("nickname", null).orEmpty()
        set(value) = prefs.edit { putString("nickname", value.take(40)) }

    /** No "How was it?" after trips. */
    var promptOff: Boolean
        get() = prefs.getBoolean("promptOff", false)
        set(value) = prefs.edit { putBoolean("promptOff", value) }

    /** The places (OSM objects, "node/123") rated on this phone, the last first: not asked about again. */
    val rated: List<String>
        get() = prefs.getString("rated", null)?.split('\n')?.filter { it.isNotEmpty() }.orEmpty()

    fun rememberRated(osm: String) = prefs.edit { putString("rated", withRated(rated, osm).joinToString("\n")) }

    // The functions below are slow: call them off the main thread.

    private fun stored(): List<StoredReviewKey> = parseReviewKeys(keyFile.getString("keys", null).orEmpty())

    @SuppressLint("ApplySharedPref", "UseKtx") // whether it was kept: a review signed with a lost key can't be changed
    private fun store(keys: List<StoredReviewKey>): Boolean = keyFile.edit().putString("keys", reviewKeyBackup(keys)).commit()

    /** The key that signs new reviews, made now if there is none. */
    @Synchronized
    fun key(): ReviewKey {
        stored().firstNotNullOfOrNull { it.open() }?.let { return it }
        val fresh = newReviewKey()
        check(store(listOf(fresh))) { "the key can't be kept" }
        return checkNotNull(fresh.open())
    }

    /** The key that signed a review, if this phone has it. */
    fun keyFor(kid: String): ReviewKey? = (stored().mapNotNull { it.open() } + listOfNotNull(boundKey())).firstOrNull { it.kid == kid }

    fun own(): OwnKeys {
        val keys = stored().mapNotNull { it.open() }
        val bound = boundKey()
        return OwnKeys((keys + listOfNotNull(bound)).mapTo(HashSet()) { it.kid }, canBackUp = keys.isNotEmpty(), bound = bound != null)
    }

    /** The keys as a file; null when there are none that can be saved. */
    fun backup(): String? = reviewKeyBackup(stored())

    /** Adds the keys of a backup to the phone's, whose own stays the one that signs. False when they weren't kept. */
    @Synchronized
    fun add(keys: List<StoredReviewKey>): Boolean = store((stored() + keys).distinct().take(MAX_REVIEW_KEYS))

    /** The key an earlier version made in the Android keystore. */
    private fun boundKey(): ReviewKey? = try {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        val private = store.getKey(ALIAS, null) as? PrivateKey
        val public = store.getCertificate(ALIAS)?.publicKey as? ECPublicKey
        if (private != null && public != null) signingKey(public, private) else null
    } catch (_: GeneralSecurityException) {
        null
    } catch (_: IOException) {
        null
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "mangrove-reviews"
    }
}
