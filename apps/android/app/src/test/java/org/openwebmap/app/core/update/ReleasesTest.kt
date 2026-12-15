package org.openwebmap.app.core.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReleasesTest {
    private val apk = "https://github.com/JannikHerter/openwebmap/releases/download/android-v0.5.0/OpenWebMap-0.5.0.apk"

    @Test
    fun `reads the server's answer`() {
        assertEquals(Release("0.5.0", apk), parseRelease("""{"version":"0.5.0","url":"$apk","more":1}"""))
        // not an answer, no https, no version
        assertNull(parseRelease("""{"error":"no release known"}"""))
        assertNull(parseRelease("""{"version":"0.5.0","url":"http://example.org/a.apk"}"""))
        assertNull(parseRelease("""{"version":"latest","url":"$apk"}"""))
        assertNull(parseRelease("<html>"))
        // a debug build trying an update from a server on the computer (adb reverse)
        val local = """{"version":"0.5.0","url":"http://localhost:8080/OpenWebMap-0.5.0.apk"}"""
        assertNull(parseRelease(local))
        assertEquals("0.5.0", parseRelease(local, loopback = true)?.version)
        assertNull(parseRelease("""{"version":"0.5.0","url":"http://localhost.example.org/a.apk"}""", loopback = true))
        assertNull(parseRelease("""{"version":"0.5.0","url":"http://127.0.0.1.example.org/a.apk"}""", loopback = true))
    }

    @Test
    fun `compares versions as numbers`() {
        assertTrue(isNewer("0.5.0", "0.4.0"))
        assertTrue(isNewer("0.10.0", "0.9.0"))
        assertTrue(isNewer("1.0", "0.9.9"))
        assertTrue(isNewer("0.4.1", "0.4.0-debug"))
        assertFalse(isNewer("0.4.0", "0.4.0"))
        assertFalse(isNewer("0.4.0", "0.4.0-debug"))
        assertFalse(isNewer("1.0", "1.0.0"))
        assertFalse(isNewer("0.3.0", "0.4.0"))
        assertFalse(isNewer("x", "0.4.0"))
    }

    @Test
    fun `asks about once a day`() {
        val day = 24 * 3_600_000L
        assertTrue(checkDue(0, day))
        assertFalse(checkDue(day, day + 3_600_000))
        assertTrue(checkDue(day, day + CHECK_EVERY_MS))
        // the clock set back
        assertTrue(checkDue(day, day - 1))
    }
}
