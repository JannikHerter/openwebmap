package org.openwebmap.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Where the part of a file begins that a server sends for a download that goes on. */
class RangeStartTest {
    @Test
    fun `reads the first byte of a Content-Range`() {
        assertEquals(5L, rangeStart("bytes 5-9/10"))
        assertEquals(241356700L, rangeStart("bytes 241356700-241356799/241356800"))
        assertEquals(0L, rangeStart(" bytes 0-9/*"))
        assertNull(rangeStart(null))
        assertNull(rangeStart(""))
        assertNull(rangeStart("bytes */10"))
        assertNull(rangeStart("items 5-9/10"))
    }
}
