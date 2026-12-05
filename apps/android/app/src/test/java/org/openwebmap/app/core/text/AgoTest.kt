package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant

/** A port of the web app's lib/format.test.ts `formatAgo`. */
class AgoTest {
    private val now = Instant.parse("2026-11-25T12:00:00Z").toEpochMilli()
    private fun ago(ms: Long) = agoOf(Instant.ofEpochMilli(now - ms).toString(), now)

    @Test
    fun `goes from minutes to hours to days`() {
        assertEquals(Ago.JustNow, ago(20_000))
        assertEquals(Ago.Minutes(5), ago(5 * 60_000L))
        assertEquals(Ago.Hours(5), ago(5 * 3_600_000L))
        assertEquals(Ago.Hours(28), ago(28 * 3_600_000L))
        assertEquals(Ago.Days(2), ago(40 * 3_600_000L))
        assertEquals(Ago.Days(29), ago(687 * 3_600_000L))
        assertNull(agoOf("yesterday", now))
    }
}
