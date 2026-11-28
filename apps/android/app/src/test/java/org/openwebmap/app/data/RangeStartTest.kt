package org.openwebmap.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Which part of a file a server says it sends for a download that goes on. */
class RangeStartTest {
    @Test
    fun `reads where the part begins and how large the file is`() {
        assertEquals(5L to 10L, contentRange("bytes 5-9/10"))
        assertEquals(241356700L to 241356800L, contentRange("bytes 241356700-241356799/241356800"))
        // a server that doesn't say how large the file is
        assertEquals(0L to null, contentRange(" bytes 0-9/*"))
        assertNull(contentRange(null))
        assertNull(contentRange(""))
        assertNull(contentRange("bytes */10"))
        assertNull(contentRange("items 5-9/10"))
        assertNull(contentRange("bytes 5-9"))
    }
}
