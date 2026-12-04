package org.openwebmap.app.core.live

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

/** A port of the web app's live/crypto.test.ts, plus reading what the browser writes. */
class LiveCryptoTest {
    private val position = LivePosition(lat = 50.9413, lon = 6.9583, accuracy = 12.0, t = 1_795_000_000_000)

    @Test
    fun `round-trips through the text form of the key, as in the link`() {
        val (key, text) = newLiveKey()
        val blob = encryptPosition(key, position)
        assertTrue(Regex("^[A-Za-z0-9_-]{16}$").matches(blob.iv))
        val viewer = importLiveKey(text)
        assertNotNull(viewer)
        assertEquals(position, decryptPosition(viewer!!, blob))
    }

    @Test
    fun `the relay sees nothing readable`() {
        val (key) = newLiveKey()
        val blob = encryptPosition(key, position)
        assertFalse(blob.data.contains("50.94"))
        assertFalse(String(Base64.getUrlDecoder().decode(blob.data), Charsets.ISO_8859_1).contains("lat"))
    }

    @Test
    fun `fails closed with the wrong key or tampered data`() {
        val a = newLiveKey()
        val b = newLiveKey()
        val blob = encryptPosition(a.first, position)
        assertNull(decryptPosition(importLiveKey(b.second)!!, blob))
        val own = importLiveKey(a.second)!!
        // one character in the middle becomes another one (the last ones can decode to the same bytes)
        val mid = blob.data.length / 2
        val other = if (blob.data[mid] == 'A') 'B' else 'A'
        val tampered = blob.copy(data = blob.data.substring(0, mid) + other + blob.data.substring(mid + 1))
        assertNull(decryptPosition(own, tampered))
    }

    @Test
    fun `rejects keys of the wrong size`() {
        assertNull(importLiveKey("abc"))
        assertNull(importLiveKey(Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(16))))
        assertNull(importLiveKey("not base64 at all!"))
    }

    @Test
    fun `writes the position JSON the browser reads`() {
        // the plain text is what the web app's JSON.parse expects: whole numbers without ".0"
        val (key, text) = newLiveKey()
        val blob = encryptPosition(key, LivePosition(52.0, 5.0, null, 1_795_000_000_000))
        val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            javax.crypto.Cipher.DECRYPT_MODE,
            importLiveKey(text)!!,
            javax.crypto.spec.GCMParameterSpec(128, Base64.getUrlDecoder().decode(blob.iv)),
        )
        assertEquals("""{"lat":52,"lon":5,"t":1795000000000}""", String(cipher.doFinal(Base64.getUrlDecoder().decode(blob.data))))
    }

    @Test
    fun `leaves out positions that make no sense`() {
        val (key) = newLiveKey()
        assertNull(decryptPosition(key, encryptPosition(key, position.copy(lat = 91.0))))
    }
}
