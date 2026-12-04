package org.openwebmap.app.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.core.content.edit
import org.openwebmap.app.core.api.ReviewKey
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

/**
 * The phone's reviewer key for open reviews (web: mangrove.ts `deviceKey`): a P-256 key made on
 * first use in the Android keystore, which signs but never lets the private key out. Reviews
 * written with it can be told apart from others' but carry no name unless one is given. Also
 * the name shown with them, as last typed.
 */
class ReviewKeys(context: Context) {
    private val prefs = context.getSharedPreferences("reviews", Context.MODE_PRIVATE)

    var nickname: String
        get() = prefs.getString("nickname", null).orEmpty()
        set(value) = prefs.edit { putString("nickname", value.take(40)) }

    /** The key, made now if there is none (slow: call it off the main thread). */
    fun key(): ReviewKey {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        if (!store.containsAlias(ALIAS)) {
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE).apply {
                initialize(
                    KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                        .setDigests(KeyProperties.DIGEST_SHA256)
                        .build(),
                )
            }.generateKeyPair()
        }
        val private = store.getKey(ALIAS, null) as PrivateKey
        val public = store.getCertificate(ALIAS).publicKey as ECPublicKey
        return object : ReviewKey {
            override val publicKey = public
            override fun sign(data: ByteArray): ByteArray =
                Signature.getInstance("SHA256withECDSA").run {
                    initSign(private)
                    update(data)
                    sign()
                }
        }
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "mangrove-reviews"
    }
}
